import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import type { AgentClientIdentity } from '../../src/contracts/agent.js';

/**
 * 按 DOI 新建条目时必须带上书目。
 *
 * 回归背景：早期实现只用 `title + DOI` 建条目，得到"瘦条目"——
 * 期刊/年份/作者/卷期页全空，连期刊指标都无法查询。
 */

function identity(ctx: { now(): string }): AgentClientIdentity {
  return {
    clientId: 'writer',
    displayName: 'Writer',
    pairedAt: ctx.now(),
    permissions: ['read', 'write_collection'],
    revokedAt: null,
  };
}

test('按 DOI 建条目会写入期刊、年份与作者（来自 DOI 翻译器）', async (t) => {
  const zotero = createFakeZotero({
    collections: [{ key: 'COLL0001', name: '目标收藏夹' }],
    translateRecords: [
      {
        DOI: '10.1364/OE.439869',
        title: 'Ultimate phase sensitivity in surface plasmon resonance sensors',
        publicationTitle: 'Optics Express',
        ISSN: '1094-4087',
        date: '2021-06-21',
        volume: '29',
        pages: '20001-20012',
        creators: [
          { firstName: 'San', lastName: 'Zhang', creatorType: 'author' },
          { firstName: 'Si', lastName: 'Li', creatorType: 'author' },
        ],
      },
    ],
  });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  t.after(() => app.stop());
  await app.start();

  const runtime = app.agent!.runtime;
  const ctx = runtime.createContext('create-with-bibliography');
  const result = await runtime.surface.addToCollection(
    identity(ctx),
    {
      target: { libraryId: 1, collectionKey: 'COLL0001' },
      item: null,
      doi: '10.1364/OE.439869',
      title: null,
    },
    ctx,
  );

  assert.ok(['success', 'partial'].includes(result.status), result.error?.message ?? result.note ?? '');
  assert.equal(result.value?.status, 'created');
  const created = zotero.findItem(result.value!.item!.itemKey);
  assert.ok(created);
  assert.equal(created.getField('publicationTitle'), 'Optics Express', '期刊必须写入');
  assert.equal(created.getField('ISSN'), '1094-4087');
  assert.equal(created.getField('date'), '2021', '年份必须写入');
  assert.equal(created.getCreators?.().length, 2, '作者必须写入');
  assert.equal(zotero.httpCalls.length, 0, '走翻译器，不额外打网络');
});

test('DOI 查不到书目时仍能建条目，只是保持最小字段（不阻断入库）', async (t) => {
  const zotero = createFakeZotero({
    collections: [{ key: 'COLL0001', name: '目标收藏夹' }],
    translateRecords: [],
  });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  t.after(() => app.stop());
  await app.start();

  const runtime = app.agent!.runtime;
  const ctx = runtime.createContext('create-without-bibliography');
  const result = await runtime.surface.addToCollection(
    identity(ctx),
    {
      target: { libraryId: 1, collectionKey: 'COLL0001' },
      item: null,
      doi: '10.9999/unknown.2020.001',
      title: 'A title supplied by the caller',
    },
    ctx,
  );
  assert.ok(['success', 'partial'].includes(result.status), result.error?.message ?? result.note ?? '');
  assert.equal(result.value?.status, 'created');
  const created = zotero.findItem(result.value!.item!.itemKey);
  assert.ok(created);
  assert.equal(created.getField('title'), 'A title supplied by the caller');
  assert.equal(created.getField('publicationTitle'), '');
});
