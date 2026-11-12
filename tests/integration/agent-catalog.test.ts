import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import type { AgentClientIdentity } from '../../src/contracts/agent.js';

/**
 * 目录读取与收藏夹写入的真实装配验证。
 *
 * 只用 fake Zotero 与内存存储：不联网、不碰真实文库；
 * 重点验证"Zotero 原始字段 + 插件存储"能同时读到，以及写入只走 storage。
 */
test('get_item_details 同时返回 Zotero 原始字段与插件附加信息', async (t) => {
  const zotero = createFakeZotero({
    items: [
      {
        key: 'PAPER001',
        fields: {
          title: 'Sparse attention for long documents',
          DOI: '10.1000/paper001',
          date: '2025-03-01',
          publicationTitle: 'Journal of Examples',
          ISSN: '1234-5678',
          volume: '12',
          pages: '1-9',
          abstractNote: '已有摘要正文。',
        },
        creators: [{ firstName: 'San', lastName: 'Zhang', creatorType: 'author' }],
        tags: ['pe/kw:sparse attention', 'user-tag'],
        collections: ['COLL0001'],
      },
    ],
    collections: [{ key: 'COLL0001', name: '变压器综述', itemKeys: ['PAPER001'] }],
  });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  t.after(() => app.stop());
  await app.start();

  const runtime = app.agent!.runtime;
  const ctx = runtime.createContext('catalog-detail-test');
  const client: AgentClientIdentity = {
    clientId: 'reader',
    displayName: 'Reader',
    pairedAt: ctx.now(),
    permissions: ['read'],
    revokedAt: null,
  };
  const ref = { libraryId: 1, itemKey: 'PAPER001' };

  const result = await runtime.surface.getItemDetails(client, [ref], ctx);
  assert.equal(result.status, 'success', result.note ?? result.error?.message);
  const row = result.value?.items[0];
  assert.ok(row);
  assert.equal(row.itemType, 'journalArticle');
  assert.equal(row.doi, '10.1000/paper001');
  assert.equal(row.year, 2025);
  assert.equal(row.journal?.title, 'Journal of Examples');
  assert.deepEqual(row.authors.map((author) => author.lastName), ['Zhang']);
  assert.equal(row.missing.abstract, false);
  assert.deepEqual(row.collections, [{ libraryId: 1, collectionKey: 'COLL0001' }]);
  // 关键词以 `pe/kw:` 前缀写入，读回不带前缀；用户标签不进关键词。
  assert.deepEqual(row.extras.keywords, ['sparse attention']);
  assert.equal(zotero.httpCalls.length, 0, '详情读取不得联网');
});

test('list_collections 读取真实收藏夹层级与成员数', async (t) => {
  const zotero = createFakeZotero({
    items: [{ key: 'PAPER001', fields: { title: 'A' }, collections: ['COLL0002'] }],
    collections: [
      { key: 'COLL0001', name: '父收藏夹' },
      { key: 'COLL0002', name: '子收藏夹', parentKey: 'COLL0001', itemKeys: ['PAPER001'] },
    ],
  });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  t.after(() => app.stop());
  await app.start();
  const runtime = app.agent!.runtime;
  const ctx = runtime.createContext('catalog-collections-test');
  const client: AgentClientIdentity = {
    clientId: 'reader',
    displayName: 'Reader',
    pairedAt: ctx.now(),
    permissions: ['read'],
    revokedAt: null,
  };

  const result = await runtime.surface.listCollections(client, 1, ctx);
  assert.equal(result.status, 'success', result.note ?? result.error?.message);
  const rows = result.value?.items ?? [];
  assert.deepEqual(rows.map((row) => row.collectionKey).sort(), ['COLL0001', 'COLL0002']);
  const child = rows.find((row) => row.collectionKey === 'COLL0002');
  assert.equal(child?.parentCollectionKey, 'COLL0001');
  assert.equal(child?.itemCount, 1);
});

test('add_to_collection 把已存在条目加入收藏夹并留下撤销令牌', async (t) => {
  const zotero = createFakeZotero({
    items: [{ key: 'PAPER001', fields: { title: 'A', DOI: '10.1000/paper001' } }],
    collections: [{ key: 'COLL0001', name: '目标收藏夹' }],
  });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  t.after(() => app.stop());
  await app.start();
  const runtime = app.agent!.runtime;
  const ctx = runtime.createContext('catalog-add-test');
  const client: AgentClientIdentity = {
    clientId: 'writer',
    displayName: 'Writer',
    pairedAt: ctx.now(),
    permissions: ['read', 'write_collection'],
    revokedAt: null,
  };

  const result = await runtime.surface.addToCollection(
    client,
    {
      target: { libraryId: 1, collectionKey: 'COLL0001' },
      item: { libraryId: 1, itemKey: 'PAPER001' },
      doi: null,
      title: null,
    },
    ctx,
  );
  assert.ok(['success', 'partial'].includes(result.status), result.error?.message ?? result.note ?? '');
  assert.equal(result.value?.status, 'linked_existing');
  assert.equal(result.value?.item?.itemKey, 'PAPER001');
  assert.ok(result.value?.undoToken, '写入必须留下撤销令牌');
  assert.equal(zotero.httpCalls.length, 0, '加入收藏夹不得联网');
});

test('缺少强标识时只给题名不会入库，如实返回 denied', async (t) => {
  const zotero = createFakeZotero({ collections: [{ key: 'COLL0001', name: '目标收藏夹' }] });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  t.after(() => app.stop());
  await app.start();
  const runtime = app.agent!.runtime;
  const ctx = runtime.createContext('catalog-add-title-only');
  const client: AgentClientIdentity = {
    clientId: 'writer',
    displayName: 'Writer',
    pairedAt: ctx.now(),
    permissions: ['read', 'write_collection'],
    revokedAt: null,
  };

  const result = await runtime.surface.addToCollection(
    client,
    {
      target: { libraryId: 1, collectionKey: 'COLL0001' },
      item: null,
      doi: null,
      title: 'Only a title without identifiers',
    },
    ctx,
  );
  assert.ok(['success', 'partial'].includes(result.status), result.error?.message ?? '');
  assert.equal(result.value?.status, 'denied');
  assert.match(result.value?.reason ?? '', /强标识/);
});
