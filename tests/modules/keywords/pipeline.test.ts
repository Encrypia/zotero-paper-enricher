import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fixtureItemRef } from '../../../src/contracts/mocks/index.js';
import { createKeywordsService } from '../../../src/modules/keywords/index.js';
import { createFakeAi, createTestContext, testConfirmation, testMaterial } from './helpers.js';

describe('AI 关闭时只用作者关键词', () => {
  it('不调用 AI，候选项全部标为作者来源', async () => {
    const ai = createFakeAi();
    const service = createKeywordsService({ ai: ai.service, settings: { aiEnabled: false } });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0001' });

    const result = await service.proposeCandidates(
      { items: [{ material, author: { extra: 'keywords: BERT; RoBERTa', tags: [] } }] },
      ctx,
    );

    assert.equal(result.status, 'success');
    assert.equal(ai.requests.length, 0);
    const proposal = result.value?.proposals[0];
    assert.deepEqual(proposal?.candidates.map((candidate) => candidate.term), ['BERT', 'RoBERTa']);
    assert.ok(proposal?.candidates.every((candidate) => candidate.source === 'author'));
    assert.equal(proposal?.aiUsed, false);
  });

  it('没有作者关键词时不编造，buildIndex 返回 not_found', async () => {
    const ai = createFakeAi();
    const service = createKeywordsService({ ai: ai.service, settings: { aiEnabled: false } });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0002' });

    const result = await service.buildIndex(material, ctx);
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /AI 未启用/);
    assert.equal(ai.requests.length, 0);
  });

  it('buildIndex 用作者关键词建立七类索引并带上归一表版本', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false }, taxonomyVersion: 'tax-7' });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0003' });

    service.collectAuthorKeywords({
      itemKey: '1/ITEM0003',
      extra: 'keywords: 深度学习; BERT',
      tags: [],
    });
    const result = await service.buildIndex(material, ctx);

    assert.equal(result.status, 'success');
    const index = result.value;
    assert.deepEqual(index?.topics.map((term) => term.term), ['深度学习', 'BERT']);
    assert.equal(index?.taxonomyVersion, 'tax-7');
    assert.equal(index?.materialHash, material.materialHash);
    assert.equal(index?.provenance.provider, 'keywords');
    assert.deepEqual(index?.topics[0]?.evidenceRefs, ['author:extra:keywords:深度学习']);
  });
});

describe('AI 候选词与来源区分', () => {
  it('有发送确认时从摘要生成候选，并保留 model 来源与证据', async () => {
    const ai = createFakeAi({
      terms: { terms: [{ term: 'Transformer', category: 'methods', evidenceRefs: ['abstract'] }] },
    });
    const service = createKeywordsService({ ai: ai.service, settings: { aiEnabled: true } });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0010' });

    const result = await service.proposeCandidates(
      {
        items: [{ material, author: { extra: 'keywords: BERT', tags: [] } }],
        aiConfirmation: testConfirmation(),
      },
      ctx,
    );

    assert.equal(result.status, 'success');
    assert.equal(ai.requests.length, 1);
    assert.equal(ai.requests[0]?.task, 'keywords');
    assert.equal(ai.requests[0]?.materials[0]?.kind, 'abstract');
    const proposal = result.value?.proposals[0];
    const model = proposal?.candidates.find((candidate) => candidate.source === 'model');
    assert.equal(model?.term, 'Transformer');
    assert.deepEqual(model?.evidenceRefs, ['abstract']);
    assert.equal(model?.category, 'methods');
    assert.equal(proposal?.aiUsed, true);
  });

  it('缺少发送确认时降级为仅作者关键词，且不发起请求', async () => {
    const ai = createFakeAi({ terms: { terms: [{ term: 'Transformer', category: 'methods', evidenceRefs: [] }] } });
    const service = createKeywordsService({ ai: ai.service, settings: { aiEnabled: true } });
    const ctx = createTestContext();

    const result = await service.proposeCandidates(
      { items: [{ material: testMaterial({ itemKey: 'ITEM0011' }), author: { extra: 'keywords: BERT', tags: [] } }] },
      ctx,
    );

    assert.equal(ai.requests.length, 0);
    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /发送确认/);
    assert.deepEqual(
      result.value?.proposals[0]?.candidates.map((candidate) => candidate.source),
      ['author'],
    );
  });

  it('AI 失败时只用作者关键词并说明原因', async () => {
    const ai = createFakeAi({ status: 'failed' });
    const service = createKeywordsService({ ai: ai.service, settings: { aiEnabled: true } });
    const ctx = createTestContext();

    const result = await service.proposeCandidates(
      {
        items: [{ material: testMaterial({ itemKey: 'ITEM0012' }), author: { extra: 'keywords: BERT', tags: [] } }],
        aiConfirmation: testConfirmation(),
      },
      ctx,
    );

    const proposal = result.value?.proposals[0];
    assert.equal(proposal?.modelCount, 0);
    assert.ok(proposal?.notes.some((note) => note.includes('AI 候选词生成失败')));
  });

  it('没有摘要时不调用 AI', async () => {
    const ai = createFakeAi({ terms: { terms: [{ term: 'Transformer', category: 'methods', evidenceRefs: [] }] } });
    const service = createKeywordsService({ ai: ai.service, settings: { aiEnabled: true } });
    const ctx = createTestContext();

    const result = await service.proposeCandidates(
      {
        items: [
          {
            material: testMaterial({ itemKey: 'ITEM0013', abstractText: null }),
            author: { extra: 'keywords: BERT', tags: [] },
          },
        ],
        aiConfirmation: testConfirmation(),
      },
      ctx,
    );

    assert.equal(ai.requests.length, 0);
    assert.ok(result.value?.proposals[0]?.notes.some((note) => note.includes('没有摘要')));
  });
});

describe('会话内 AI 结果暂存', () => {
  it('同一材料重复生成只请求一次 AI', async () => {
    const ai = createFakeAi({ terms: { terms: [{ term: 'Transformer', category: 'methods', evidenceRefs: [] }] } });
    const service = createKeywordsService({ ai: ai.service, settings: { aiEnabled: true } });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0020' });
    const request = {
      items: [{ material, author: { extra: 'keywords: BERT', tags: [] } }],
      aiConfirmation: testConfirmation(),
    };

    await service.proposeCandidates(request, ctx);
    const second = await service.proposeCandidates(request, ctx);

    assert.equal(ai.requests.length, 1);
    assert.equal(second.value?.proposals[0]?.aiFromCache, true);
    assert.equal(second.value?.aiCalls, 0);
  });

  it('关闭界面丢弃未确认词，但保留已生成的 AI 结果', async () => {
    const ai = createFakeAi({ terms: { terms: [{ term: 'Transformer', category: 'methods', evidenceRefs: [] }] } });
    const service = createKeywordsService({ ai: ai.service, settings: { aiEnabled: true } });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0021' });
    const request = {
      items: [{ material, author: { extra: 'keywords: BERT', tags: [] } }],
      aiConfirmation: testConfirmation(),
    };

    await service.proposeCandidates(request, ctx);
    assert.equal(service.pendingProposals().length, 1);
    assert.equal(service.newTerms().length, 2, '作者词与 AI 词都是新词');
    assert.equal(service.discardPending(), 1);
    assert.equal(service.pendingProposals().length, 0);
    assert.equal(service.newTerms().length, 0, '关闭界面时未确认的新词一并丢弃');

    const again = await service.proposeCandidates(request, ctx);
    assert.equal(ai.requests.length, 1);
    assert.equal(again.value?.proposals[0]?.aiFromCache, true);
  });
});

describe('新词容器满时暂停整批', () => {
  it('容器满后不再处理剩余条目', async () => {
    const ai = createFakeAi({ terms: { terms: [] } });
    const service = createKeywordsService({
      ai: ai.service,
      settings: { aiEnabled: true, newTermCapacity: 2 },
    });
    const ctx = createTestContext();
    const items = ['A', 'B', 'C'].map((suffix) => ({
      material: testMaterial({ itemKey: `ITEM003${suffix}` }),
      author: { extra: `keywords: 新词${suffix}`, tags: [] },
    }));

    const result = await service.proposeCandidates({ items, aiConfirmation: testConfirmation() }, ctx);

    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /新词容器已满/);
    assert.equal(result.value?.paused, true);
    assert.equal(result.value?.processed, 2);
    assert.equal(result.value?.total, 3);
    assert.equal(ai.requests.length, 2);
    assert.equal(service.newTerms().length, 2);
    assert.equal(service.pendingProposals().length, 2);
  });
});

describe('确认与写入', () => {
  it('没有证据的关键词被拒绝，模型推断词允许无证据', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false } });
    const ctx = createTestContext();

    const result = await service.confirmItem(
      {
        itemKey: '1/ITEM0040',
        selections: [
          { term: '无证据词', source: 'author' },
          { term: '模型推断词', source: 'model', category: 'methods' },
        ],
      },
      ctx,
    );

    assert.equal(result.status, 'partial');
    assert.equal(result.value?.status, 'partial');
    assert.equal(result.value?.accepted.length, 1);
    assert.equal(result.value?.accepted[0]?.term, '模型推断词');
    assert.equal(result.value?.accepted[0]?.source, 'model');
    assert.deepEqual(result.value?.accepted[0]?.evidenceRefs, []);
    assert.equal(result.value?.rejected.length, 1);
    assert.match(result.value?.rejected[0]?.reason ?? '', /缺少证据/);
  });

  it('超过每篇上限时整体拒绝，不写入任何关键词', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false, maxKeywordsPerItem: 10 } });
    const ctx = createTestContext();
    const selections = Array.from({ length: 11 }, (_, index) => ({
      term: `术语${index}`,
      source: 'author' as const,
      evidenceRefs: [`author:extra:keywords:术语${index}`],
    }));

    const result = await service.confirmItem({ itemKey: '1/ITEM0041', selections }, ctx);

    assert.equal(result.value?.status, 'denied');
    assert.equal(result.value?.accepted.length, 0);
    assert.match(result.value?.note ?? '', /10 个关键词上限/);
    assert.equal(service.vocabularySnapshot().length, 0);
    assert.equal(service.getIndex(fixtureItemRef({ itemKey: 'ITEM0041' })), null);
  });

  it('确认后的新词进入全库词库，其他条目命中时标为已有词库', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false } });
    const ctx = createTestContext();
    const first = testMaterial({ itemKey: 'ITEM0050' });
    const second = testMaterial({ itemKey: 'ITEM0051' });

    await service.proposeCandidates(
      { items: [{ material: first, author: { extra: 'keywords: 深度学习', tags: [] } }] },
      ctx,
    );
    const confirmed = await service.confirmItem(
      { itemKey: '1/ITEM0050', selections: [{ term: '深度学习', source: 'author' }] },
      ctx,
    );
    assert.equal(confirmed.value?.status, 'written');
    assert.equal(service.vocabularySnapshot().length, 1);
    assert.equal(service.newTerms().length, 0);

    const next = await service.proposeCandidates(
      { items: [{ material: second, author: { extra: 'keywords: 深度学习', tags: [] } }] },
      ctx,
    );
    assert.equal(next.value?.proposals[0]?.candidates[0]?.source, 'extracted');
    assert.equal(next.value?.proposals[0]?.vocabularyHitCount, 1);
  });

  it('索引按类别归档，并可按条目取回', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false } });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0052' });

    await service.proposeCandidates(
      {
        items: [
          {
            material,
            author: { extra: 'keywords: 深度学习', tags: [] },
            collections: [{ libraryId: 1, collectionKey: 'COLL1' }],
          },
        ],
      },
      ctx,
    );
    await service.confirmItem(
      {
        itemKey: '1/ITEM0052',
        selections: [{ term: '深度学习', source: 'author', category: 'methods' }],
      },
      ctx,
    );

    const index = service.getIndex(fixtureItemRef({ itemKey: 'ITEM0052' }));
    assert.deepEqual(index?.methods.map((term) => term.term), ['深度学习']);
    assert.deepEqual(index?.topics, []);
    assert.deepEqual(service.listIndexes()[0]?.collections, ['1/COLL1']);
  });

  it('每篇上限同时约束默认勾选与直接建索引的条数', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false, maxKeywordsPerItem: 10 } });
    const ctx = createTestContext();
    const keywords = Array.from({ length: 12 }, (_, index) => `术语${index}`);

    const proposal = await service.proposeCandidates(
      { items: [{ material: testMaterial({ itemKey: 'ITEM0063' }), author: { extra: `keywords: ${keywords.join('; ')}`, tags: [] } }] },
      ctx,
    );
    const candidates = proposal.value?.proposals[0]?.candidates ?? [];
    assert.equal(candidates.length, 12, '候选项全部展示，由用户自己取舍');
    assert.equal(candidates.filter((candidate) => candidate.defaultSelected).length, 10);

    const built = await service.buildIndex(testMaterial({ itemKey: 'ITEM0064' }), ctx);
    assert.equal(built.status, 'not_found', '未登记作者关键词的条目不应建索引');

    service.collectAuthorKeywords({ itemKey: '1/ITEM0064', extra: `keywords: ${keywords.join('; ')}`, tags: [] });
    const indexed = await service.buildIndex(testMaterial({ itemKey: 'ITEM0064' }), ctx);
    assert.equal(indexed.value?.topics.length, 10);
  });

  it('空选择被明确拒绝', async () => {
    const service = createKeywordsService();
    const ctx = createTestContext();
    const result = await service.confirmItem({ itemKey: '1/ITEM0060', selections: [] }, ctx);
    assert.equal(result.value?.status, 'denied');
    assert.match(result.value?.note ?? '', /没有勾选/);
  });

  it('编辑后的候选词带原候选证据仍可入库', async () => {
    const service = createKeywordsService({ settings: { aiEnabled: false } });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0061' });

    const proposal = await service.proposeCandidates(
      { items: [{ material, author: { extra: 'keywords: BERT', tags: [] } }] },
      ctx,
    );
    const evidence = proposal.value?.proposals[0]?.candidates[0]?.evidenceRefs ?? [];

    const result = await service.confirmItem(
      {
        itemKey: '1/ITEM0061',
        selections: [{ term: 'BERT 预训练模型', source: 'author', evidenceRefs: evidence }],
      },
      ctx,
    );

    assert.equal(result.value?.status, 'written');
    assert.equal(result.value?.accepted[0]?.term, 'BERT 预训练模型');
    assert.deepEqual(result.value?.accepted[0]?.evidenceRefs, evidence);
  });

  it('索引保留原文术语、规范词、语言与来源', async () => {
    const service = createKeywordsService({
      settings: { aiEnabled: false },
      aliases: { entries: [{ alias: 'DL', canonical: 'deep learning' }] },
    });
    const ctx = createTestContext();
    const material = testMaterial({ itemKey: 'ITEM0062' });

    const proposal = await service.proposeCandidates(
      { items: [{ material, author: { extra: 'keywords: DL; 深度学习', tags: [] } }] },
      ctx,
    );
    const sources = proposal.value?.proposals[0]?.candidates.map((candidate) => candidate.source);
    assert.deepEqual(sources, ['author', 'alias']);

    await service.confirmItem(
      {
        itemKey: '1/ITEM0062',
        selections: [
          { term: 'DL', source: 'alias' },
          { term: '深度学习', source: 'author' },
        ],
      },
      ctx,
    );

    const index = service.getIndex(fixtureItemRef({ itemKey: 'ITEM0062' }));
    const aliasTerm = index?.topics.find((term) => term.term === 'DL');
    assert.equal(aliasTerm?.normalized, 'deep learning');
    assert.equal(aliasTerm?.source, 'alias');
    assert.equal(aliasTerm?.language, 'en');
    assert.deepEqual(aliasTerm?.evidenceRefs, ['author:extra:keywords:dl']);

    const authorTerm = index?.topics.find((term) => term.term === '深度学习');
    assert.equal(authorTerm?.normalized, '深度学习');
    assert.equal(authorTerm?.source, 'author');
    assert.equal(authorTerm?.language, 'zh');
  });
});
