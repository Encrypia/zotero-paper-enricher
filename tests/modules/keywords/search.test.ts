import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CollectionRef } from '../../../src/contracts/identity.js';
import type { JobContext } from '../../../src/contracts/jobs.js';
import { createKeywordsService, type KeywordsServiceMethods } from '../../../src/modules/keywords/index.js';
import { createTestContext, testMaterial } from './helpers.js';

async function seed(
  service: KeywordsServiceMethods,
  ctx: JobContext,
  itemKey: string,
  keywords: string[],
  collections: CollectionRef[] = [],
): Promise<void> {
  service.collectAuthorKeywords({
    itemKey: `1/${itemKey}`,
    extra: `keywords: ${keywords.join('; ')}`,
    tags: [],
  });
  if (collections.length > 0) service.registerCollections(`1/${itemKey}`, collections);
  const result = await service.buildIndex(testMaterial({ itemKey, title: `题名 ${itemKey}` }), ctx);
  assert.equal(result.status, 'success', `建立索引失败：${result.note ?? ''}`);
}

describe('结构化检索', () => {
  it('主题筛选命中并保留可追溯的条目与证据', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false } });
    const ctx = createTestContext();
    await seed(service, ctx, 'ITEM0101', ['BERT', '深度学习']);

    const result = await service.search({ topics: ['BERT'], text: null, limit: 10 }, null, ctx);

    assert.equal(result.status, 'success');
    const hit = result.value?.[0];
    assert.equal(hit?.identity.item?.itemKey, 'ITEM0101');
    assert.equal(hit?.identity.title, '题名 ITEM0101');
    assert.deepEqual(hit?.matchedTerms, ['BERT']);
    assert.deepEqual(hit?.evidenceRefs, ['author:extra:keywords:bert']);
    assert.match(hit?.reason ?? '', /主题：BERT/);
  });

  it('方法/数据集组合筛选要求同时命中', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false } });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0102', title: '题名 ITEM0102' });
    await service.proposeCandidates(
      { items: [{ material, author: { extra: 'keywords: 深度学习; ImageNet', tags: [] } }] },
      ctx,
    );
    await service.confirmItem(
      {
        itemKey: '1/ITEM0102',
        selections: [
          { term: '深度学习', source: 'author', category: 'methods' },
          { term: 'ImageNet', source: 'author', category: 'datasets' },
        ],
      },
      ctx,
    );

    const both = await service.search({ methods: ['深度学习'], datasets: ['ImageNet'], text: null, limit: 10 }, null, ctx);
    assert.equal(both.value?.length, 1);

    const mismatch = await service.search({ methods: ['深度学习'], datasets: ['CIFAR'], text: null, limit: 10 }, null, ctx);
    assert.equal(mismatch.value?.length, 0);
  });

  it('文本检索做全半角与大小写归一，并给出命中次数', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false } });
    const ctx = createTestContext();
    await seed(service, ctx, 'ITEM0103', ['BERT', 'BERT-based']);
    await seed(service, ctx, 'ITEM0104', ['RoBERTa']);

    const result = await service.search({ text: 'ｂｅｒｔ', limit: 10 }, null, ctx);

    assert.equal(result.value?.length, 1);
    assert.match(result.value?.[0]?.reason ?? '', /命中 2 次/);
    assert.deepEqual(new Set(result.value?.[0]?.matchedTerms), new Set(['BERT', 'BERT-based']));
  });

  it('按收藏夹筛选，且索引跨收藏夹共享', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false } });
    const ctx = createTestContext();
    const collA: CollectionRef = { libraryId: 1, collectionKey: 'COLL-A' };
    const collB: CollectionRef = { libraryId: 1, collectionKey: 'COLL-B' };
    await seed(service, ctx, 'ITEM0105', ['BERT'], [collA]);
    await seed(service, ctx, 'ITEM0106', ['BERT'], [collB]);

    const all = await service.search({ topics: ['bert'], text: null, limit: 10 }, null, ctx);
    assert.equal(all.value?.length, 2);

    const onlyA = await service.search({ topics: ['bert'], text: null, limit: 10 }, collA, ctx);
    assert.equal(onlyA.value?.length, 1);
    assert.equal(onlyA.value?.[0]?.identity.item?.itemKey, 'ITEM0105');
  });

  it('别名表的规范词可用于查询', async () => {
    const service = createKeywordsService({
      settings: { aiEnabled: false },
      aliases: { entries: [{ alias: 'deep learning', canonical: '深度学习' }] },
    });
    const ctx = createTestContext();
    await seed(service, ctx, 'ITEM0107', ['深度学习']);

    const result = await service.search({ topics: ['Deep Learning'], text: null, limit: 10 }, null, ctx);
    assert.equal(result.value?.length, 1);
  });

  it('没有筛选条件时明确返回 not_requested', async () => {
    const service = createKeywordsService();
    const ctx = createTestContext();
    const result = await service.search({ text: null, limit: 10 }, null, ctx);
    assert.equal(result.status, 'not_requested');
    assert.match(result.note ?? '', /未提供任何筛选条件/);
  });

  it('limit 限制返回条数', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false } });
    const ctx = createTestContext();
    for (const suffix of ['1', '2', '3']) await seed(service, ctx, `ITEM011${suffix}`, ['BERT']);

    const result = await service.search({ topics: ['bert'], text: null, limit: 2 }, null, ctx);
    assert.equal(result.value?.length, 2);
  });
});

describe('归一表版本变化使索引失效', () => {
  it('版本变化后旧索引被跳过并要求重建', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false }, taxonomyVersion: 'tax-1' });
    const ctx = createTestContext();
    await seed(service, ctx, 'ITEM0201', ['BERT']);

    const before = await service.search({ topics: ['bert'], text: null, limit: 10 }, null, ctx);
    assert.equal(before.value?.length, 1);

    service.setTaxonomyVersion('tax-2');
    const stale = await service.search({ topics: ['bert'], text: null, limit: 10 }, null, ctx);
    assert.equal(stale.status, 'partial');
    assert.equal(stale.value?.length, 0);
    assert.match(stale.note ?? '', /归一表版本变化失效/);

    await seed(service, ctx, 'ITEM0201', ['BERT']);
    const rebuilt = await service.search({ topics: ['bert'], text: null, limit: 10 }, null, ctx);
    assert.equal(rebuilt.status, 'success');
    assert.equal(rebuilt.value?.length, 1);
    assert.equal(service.getIndex({ libraryId: 1, itemKey: 'ITEM0201' })?.taxonomyVersion, 'tax-2');
  });
});

describe('向量检索扩展接口', () => {
  it('未配置时不调用也不上传任何材料', async () => {
    const service = createKeywordsService();
    const ctx = createTestContext();

    assert.deepEqual(service.embeddingStatus(), { configured: false, enabled: false });
    const result = await service.requestEmbeddings(
      [{ materialId: 'abstract', text: '示例摘要' }],
      true,
      ctx,
    );
    assert.equal(result.status, 'not_requested');
    assert.match(result.note ?? '', /未配置向量检索/);
  });
});
