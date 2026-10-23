import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EmbeddingProvider, KeywordTerm } from '../../../src/contracts/keywords.js';
import { createKeywordsService, selectReaderTags } from '../../../src/modules/keywords/index.js';
import { createFakeStorage, createTestContext, testMaterial, testProvenance } from './helpers.js';

function terms(count: number, source: KeywordTerm['source'] = 'author'): KeywordTerm[] {
  return Array.from({ length: count }, (_, index) => ({
    term: `术语${index}`,
    normalized: `术语${index}`,
    language: 'zh',
    source,
    evidenceRefs: [`author:extra:keywords:术语${index}`],
  }));
}

describe('读者可见标签', () => {
  it('最多 8 个，统一带 pe/ 命名空间', () => {
    const tags = selectReaderTags(terms(12), 100);
    assert.equal(tags.length, 8);
    assert.ok(tags.every((tag) => tag.startsWith('pe/')));
  });

  it('作者来源优先于模型来源', () => {
    const mixed: KeywordTerm[] = [
      { term: '模型词', normalized: '模型词', language: 'zh', source: 'model', evidenceRefs: [] },
      { term: '作者词', normalized: '作者词', language: 'zh', source: 'author', evidenceRefs: ['author:tag:作者词'] },
    ];
    assert.deepEqual(selectReaderTags(mixed, 1), ['pe/作者词']);
  });

  it('设置里的读者标签数被限制在契约上限内', () => {
    const service = createKeywordsService({ settings: { readerTagCount: 50 } });
    assert.equal(service.getSettings().readerTagCount, 8);
    assert.equal(service.readerTags(terms(20)).length, 8);
  });
});

describe('写 Zotero 标签', () => {
  it('默认关闭：不调用 storage 写标签', async () => {
    const storage = createFakeStorage();
    const service = createKeywordsService({ storage: storage.service, settings: { aiEnabled: false } });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0301' });

    await service.proposeCandidates(
      { items: [{ material, author: { extra: 'keywords: BERT', tags: [] } }] },
      ctx,
    );
    const result = await service.confirmItem(
      { itemKey: '1/ITEM0301', selections: [{ term: 'BERT', source: 'author' }] },
      ctx,
    );

    assert.equal(storage.tagWrites.length, 0);
    assert.deepEqual(result.value?.tagsRequested, []);
    assert.match(result.value?.note ?? '', /未启用写 Zotero 标签/);
  });

  it('启用后只写用户勾选的词，并保留用户已有标签', async () => {
    const storage = createFakeStorage();
    const service = createKeywordsService({
      storage: storage.service,
      settings: { aiEnabled: false, writeZoteroTags: true, readerTagCount: 3 },
    });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0302' });

    await service.proposeCandidates(
      { items: [{ material, author: { extra: 'keywords: A; B; C; D', tags: [] } }] },
      ctx,
    );
    const result = await service.confirmItem(
      {
        itemKey: '1/ITEM0302',
        selections: [
          { term: 'A', source: 'author' },
          { term: 'B', source: 'author' },
          { term: 'C', source: 'author' },
          { term: 'D', source: 'author' },
        ],
        zoteroTagTerms: ['A', 'C'],
      },
      ctx,
    );

    assert.equal(result.value?.status, 'written');
    assert.deepEqual(storage.tagWrites[0]?.tags, ['pe/A', 'pe/C']);
    assert.equal(storage.tagWrites[0]?.item.itemKey, 'ITEM0302');
  });

  it('写入只追加 pe/ 标签，从不以空列表清空标签', async () => {
    const storage = createFakeStorage();
    const service = createKeywordsService({
      storage: storage.service,
      settings: { aiEnabled: false, writeZoteroTags: true },
    });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0303' });

    await service.proposeCandidates(
      { items: [{ material, author: { extra: 'keywords: A; B', tags: [] } }] },
      ctx,
    );
    await service.confirmItem(
      {
        itemKey: '1/ITEM0303',
        selections: [{ term: 'A', source: 'author', evidenceRefs: ['author:extra:keywords:a'] }],
        zoteroTagTerms: [],
      },
      ctx,
    );

    assert.equal(storage.tagWrites.length, 0, '没有勾选标签时不得调用写标签（空列表可能被理解为清空）');

    await service.confirmItem(
      {
        itemKey: '1/ITEM0303',
        selections: [{ term: 'A', source: 'author', evidenceRefs: ['author:extra:keywords:a'] }],
        zoteroTagTerms: ['A'],
      },
      ctx,
    );
    assert.deepEqual(storage.tagWrites[0]?.tags, ['pe/A']);
    assert.ok(storage.tagWrites.every((call) => call.tags.length > 0));
    assert.ok(storage.tagWrites.every((call) => call.tags.every((tag) => tag.startsWith('pe/'))));
  });
});

describe('向量检索未启用时不发请求', () => {
  it('注入了但未启用的 provider 不会被调用', async () => {
    let calls = 0;
    const embedding: EmbeddingProvider = {
      id: 'fake-embedding',
      enabled: false,
      async embed() {
        calls += 1;
        return {
          status: 'success',
          value: [[0.1, 0.2]],
          provenance: testProvenance(),
          error: null,
          attempts: [],
          note: null,
        };
      },
    };
    const service = createKeywordsService({ embedding });
    const ctx = createTestContext();

    assert.deepEqual(service.embeddingStatus(), { configured: true, enabled: false });
    const result = await service.requestEmbeddings([{ materialId: 'abstract', text: '摘要' }], true, ctx);
    assert.equal(result.status, 'not_requested');
    assert.equal(calls, 0);
  });

  it('未获授权时同样不上传材料', async () => {
    let calls = 0;
    const embedding: EmbeddingProvider = {
      id: 'fake-embedding',
      enabled: true,
      async embed() {
        calls += 1;
        return { status: 'success', value: [[0.1]], provenance: testProvenance(), error: null, attempts: [], note: null };
      },
    };
    const service = createKeywordsService({ embedding });
    const ctx = createTestContext();

    const result = await service.requestEmbeddings([{ materialId: 'abstract', text: '摘要' }], false, ctx);
    assert.equal(result.status, 'not_requested');
    assert.match(result.note ?? '', /未获得上传授权/);
    assert.equal(calls, 0);
  });
});
