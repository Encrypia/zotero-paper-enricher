import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RecommendationRequest, RecommendationScoreName } from '../../../src/contracts/recommendations.js';
import { DEFAULT_RECOMMENDATION_BUDGET } from '../../../src/contracts/recommendations.js';
import { createRecommendationsService } from '../../../src/modules/recommendations/index.js';
import {
  recommendationByDoi,
  buildTestWorld,
  collectionRef,
  itemRef,
  makeEdge,
  makeWork,
  metricOf,
  testContext,
  type TestWorldConfig,
} from './helpers.js';

const SEED_ONE = makeWork({ doi: '10.1000/s1', itemKey: 'SEED0001', title: 'Seed One', year: 2020 });
const SEED_TWO = makeWork({ doi: '10.1000/s2', itemKey: 'SEED0002', title: 'Seed Two', year: 2019 });
const P1 = makeWork({
  doi: '10.1000/p1',
  itemKey: 'LIB00001',
  title: 'Provider One',
  year: 2018,
  issn: '1111-1111',
});
const P2 = makeWork({
  doi: '10.1000/p2',
  title: 'Provider Two',
  year: 2022,
  issn: '2222-2222',
});
const P3 = makeWork({ doi: '10.1000/p3', title: 'Provider Three', year: 2020 });

function collectionRequest(overrides: Partial<RecommendationRequest> = {}): RecommendationRequest {
  return {
    mode: 'not_in_collection',
    collection: collectionRef(),
    includeSubcollections: true,
    seedItems: [],
    excludeItems: [],
    draftCitationKeys: null,
    budget: DEFAULT_RECOMMENDATION_BUDGET,
    ...overrides,
  };
}

/** 手工小图：S1→P1、S2→P2、S1→P2。 */
function worldConfig(overrides: TestWorldConfig = {}): TestWorldConfig {
  return {
    identities: {
      SEED0001: SEED_ONE,
      SEED0002: SEED_TWO,
      LIB00001: P1,
    },
    collectionItems: [itemRef('SEED0001'), itemRef('SEED0002')],
    edges: [
      makeEdge(SEED_ONE, P1),
      makeEdge(SEED_TWO, P2),
      makeEdge(SEED_ONE, P2),
      makeEdge(SEED_ONE, SEED_TWO),
      makeEdge(SEED_TWO, P3),
    ],
    statistics: {
      'doi:10.1000/p1': 12,
      'doi:10.1000/p2': 40,
      'doi:10.1000/p3': 3,
    },
    metrics: {
      '1111-1111': [metricOf('1111-1111', { value: 4, topJournal: false, metricYear: 2023 })],
      '2222-2222': [metricOf('2222-2222', { value: 10, topJournal: true, metricYear: 2023 })],
    },
    ...overrides,
  };
}

describe('收藏夹模式（not_in_collection）', () => {
  it('排除收藏夹内已收录文献，按可复现顺序返回外部候选', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.recommend(collectionRequest(), testContext());

    assert.equal(result.status, 'success', `不应降级：${result.note ?? ''}`);
    const items = result.value ?? [];
    assert.deepEqual(
      items.map((item) => item.work.doi),
      ['10.1000/p2', '10.1000/p1', '10.1000/p3'],
    );
    assert.deepEqual(
      items.map((item) => item.rank),
      [1, 2, 3],
    );
    assert.equal(items.some((item) => item.work.doi === '10.1000/s1'), false, '收藏夹内条目必须排除');
    assert.ok(world.collections?.listCalls[0]?.includeSubcollections, '应把 includeSubcollections 透传');
  });


  it('默认先用本地引文图初筛：只读缓存、不做邻居扩展', async () => {
    const cached = buildTestWorld(worldConfig());
    await cached.service.recommend(collectionRequest(), testContext());
    const seedOnly = cached.citations.fetchCalls.every((call) => call.key.includes('10.1000/s'));
    assert.equal(seedOnly, true, `初筛阶段只应读种子的引文图：${JSON.stringify(cached.citations.fetchCalls)}`);

    const full = buildTestWorld(worldConfig());
    await full.service.recommend(collectionRequest({ prefilter: false }), testContext());
    assert.ok(
      full.citations.fetchCalls.some((call) => !call.key.includes('10.1000/s')),
      '关闭初筛后应恢复邻居扩展（会读非种子的引文图）',
    );
  });

  it('相同输入重复执行得到完全相同的顺序与分数', async () => {
    const first = await buildTestWorld(worldConfig()).service.recommend(collectionRequest(), testContext());
    const second = await buildTestWorld(worldConfig()).service.recommend(collectionRequest(), testContext());
    const snapshot = (value: typeof first.value) =>
      (value ?? []).map((item) => ({
        doi: item.work.doi,
        rank: item.rank,
        total: item.totalScore,
        parts: item.scoreParts.map((part) => [part.name, part.rawValue, part.normalizedValue]),
      }));
    assert.deepEqual(snapshot(first.value), snapshot(second.value));
  });

  it('解释中的数字与被引统计、图一致', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.recommend(collectionRequest(), testContext());
    const p2 = recommendationByDoi(result.value ?? [], '10.1000/p2');
    assert.ok(p2);
    const linkFact = p2.reasons.find((reason) => reason.kind === 'cited_by_collection_item');
    assert.equal(linkFact?.count, 2, 'S1 与 S2 都引用了 P2');
    const citedPart = p2.scoreParts.find((part) => part.name === 'cited_by');
    assert.equal(citedPart?.rawValue, 40, '被引次数必须来自引文统计而不是推测');

    const text = world.service.explain(p2);
    assert.match(text, /被选中 2 篇文献引用/);
    assert.match(text, /被引次数 40/);
  });

  it('缺失的指标按 0 计并写入 missingData', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.recommend(collectionRequest(), testContext());
    const p3 = recommendationByDoi(result.value ?? [], '10.1000/p3');
    assert.ok(p3);

    assert.ok(p3.missingData.some((entry) => entry.includes('期刊身份缺失')));
    const ifPart = p3.scoreParts.find((part) => part.name === 'impact_factor');
    assert.equal(ifPart?.normalizedValue, null);

    const recomputed = p3.scoreParts.reduce(
      (sum, part) => sum + part.weight * (part.normalizedValue ?? 0),
      0,
    );
    assert.ok(
      Math.abs((p3.totalScore ?? 0) - recomputed) < 1e-6,
      '缺失项按 0 参与总分，不得因缺失而改变权重和',
    );
    // 只有连接 0 / 关键词 0 / 被引 3 参与计分
    assert.ok((p3.totalScore ?? 0) > 0);
  });

  it('权重变化会改变顺序', async () => {
    const collectionWeight: Record<RecommendationScoreName, number> = {
      collection_link: 1,
      cited_by: 0,
      impact_factor: 0,
      top_journal: 0,
    };
    const citedWeight: Record<RecommendationScoreName, number> = {
      collection_link: 0,
      cited_by: 1,
      impact_factor: 0,
      top_journal: 0,
    };

    const byCollection = await buildTestWorld(worldConfig({ weights: collectionWeight })).service.recommend(
      collectionRequest(),
      testContext(),
    );
    const byCitations = await buildTestWorld(worldConfig({ weights: citedWeight })).service.recommend(
      collectionRequest(),
      testContext(),
    );

    assert.equal((byCollection.value ?? [])[0]?.work.doi, '10.1000/p2', '连接强度 2 > 1');
    assert.equal((byCitations.value ?? [])[0]?.work.doi, '10.1000/p2', 'P2 被引最多');
    assert.deepEqual(
      (byCollection.value ?? []).map((item) => item.work.doi),
      ['10.1000/p2', '10.1000/p3', '10.1000/p1'],
      '只按连接加权时，同为一跳连接的 P3（2020）按年份排在 P1（2018）之前',
    );
    assert.equal((byCitations.value ?? []).at(-1)?.work.doi, '10.1000/p3', '被引最少排在最后');
  });

  it('每条推荐都带算法版本、四项分项与覆盖说明', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.recommend(collectionRequest(), testContext());
    assert.ok((result.value ?? []).length > 0);
    const weightSum = result.value?.[0]?.scoreParts.reduce((sum, part) => sum + part.weight, 0) ?? 0;
    assert.ok(Math.abs(weightSum - 1) < 1e-9, '分项权重之和必须为 1');
    for (const item of result.value ?? []) {
      assert.equal(item.algorithmVersion, 'recommendations/1.2.0-network');
      assert.equal(item.scoreParts.length, 4);
      assert.ok(item.work.doi, '每条推荐都要带可核对的标识符');
      assert.ok(item.coverageNotes.some((note) => note.includes('depth=1')));
    }
    const p1 = recommendationByDoi(result.value ?? [], '10.1000/p1');
    assert.ok(p1?.coverageNotes.some((note) => note.includes('已在文库，但不在当前收藏夹')));
  });

  it('候选数超过预算时截断并降级说明', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.recommend(
      collectionRequest({ budget: { depth: 1, maxCandidates: 1 } }),
      testContext(),
    );
    assert.equal(result.status, 'partial');
    assert.equal(result.value?.length, 1);
    assert.equal(result.value?.[0]?.work.doi, '10.1000/p2', '截断按连接强度优先');
    assert.match(result.note ?? '', /超过预算 1/);
  });

  it('忽略收藏夹端口时给出可解释的拒绝', async () => {
    const world = buildTestWorld(worldConfig({ withCollections: false }));
    const result = await world.service.recommend(collectionRequest(), testContext());
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /收藏夹读取能力/);
  });
});

describe('种子模式（文献右键）', () => {
  it('只排除选中的那几篇，其余收藏夹内条目保留并标注', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.recommend(
      collectionRequest({
        seedItems: [itemRef('SEED0001')],
        excludeItems: [itemRef('SEED0001')],
        includeSubcollections: true,
      }),
      testContext(),
    );

    assert.equal(result.status, 'success', `不应降级：${result.note ?? ''}`);
    const dois = (result.value ?? []).map((item) => item.work.doi);
    assert.equal(dois.includes('10.1000/s1'), false, '选中的种子必须排除');
    assert.equal(dois.includes('10.1000/s2'), true, '未选中的收藏夹条目不排除');
    assert.equal(dois.includes('10.1000/p1'), true);

    const s2 = recommendationByDoi(result.value ?? [], '10.1000/s2');
    assert.ok(s2);
    assert.ok(s2.coverageNotes.some((note) => note.includes('已在当前收藏夹')));
  });

  it('缺少种子与收藏夹时拒绝并说明', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.recommend(
      collectionRequest({ collection: null, seedItems: [], excludeItems: [] }),
      testContext(),
    );
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /未提供种子文献/);
  });

  it('请求深度大于 1 时降级并说明只做一跳', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.recommend(
      collectionRequest({ budget: { depth: 2, maxCandidates: 10 } }),
      testContext(),
    );
    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /depth=1/);
  });
});

describe('状态标记', () => {
  it('已读候选保留标记，不感兴趣候选被过滤', async () => {
    const world = buildTestWorld(
      worldConfig({
        flags: {
          'doi:10.1000/p1': ['read'],
          'doi:10.1000/p3': ['ignored'],
        },
        containing: { LIB00001: [collectionRef('OTHER001')] },
      }),
    );
    const result = await world.service.recommend(collectionRequest(), testContext());

    const p1 = recommendationByDoi(result.value ?? [], '10.1000/p1');
    assert.ok(p1);
    assert.deepEqual(p1.statusFlags.sort(), ['in_other_collection', 'read']);
    assert.equal(recommendationByDoi(result.value ?? [], '10.1000/p3'), undefined, '不感兴趣的不再推荐');
  });

  it('setStatus / clearStatus 走注入的状态端口', async () => {
    const world = buildTestWorld(worldConfig());
    const flagged = await world.service.setStatus(P1, ['to_read', 'ignored'], testContext());
    assert.deepEqual(flagged.value, ['to_read', 'ignored']);
    const cleared = await world.service.clearStatus(P1, testContext());
    assert.deepEqual(cleared.value, []);
    assert.deepEqual(
      world.state.writes.map((entry) => entry.flags),
      [['to_read', 'ignored'], []],
    );
  });

  it('没有状态端口时返回 not_requested 并说明', async () => {
    const world = buildTestWorld();
    const serviceWithoutState = createRecommendationsService({
      citations: world.citations,
      metrics: world.metrics,
      storage: world.storage.storage,
    });
    const result = await serviceWithoutState.setStatus(P1, ['read'], testContext());
    assert.equal(result.status, 'not_requested');
    assert.match(result.note ?? '', /RecommendationStatePort/);
  });
});

describe('降级与失败', () => {
  it('引文来源全部不可用时返回可解释的 not_found', async () => {
    const world = buildTestWorld(worldConfig({ failFetch: true }));
    const result = await world.service.recommend(collectionRequest(), testContext());
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /引文来源不可用/);
    assert.match(result.note ?? '', /network_timeout/);
  });

  it('部分来源失败时返回 partial 并说明', async () => {
    const world = buildTestWorld(worldConfig({ statisticsFail: true }));
    const result = await world.service.recommend(collectionRequest(), testContext());
    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /被引次数来源部分不可用/);
    for (const item of result.value ?? []) {
      const citedPart = item.scoreParts.find((part) => part.name === 'cited_by');
      assert.equal(citedPart?.normalizedValue, null, '被引失败时该项必须缺失而不是 0 被冒认');
      assert.ok(item.missingData.some((entry) => entry.includes('被引次数不可用')));
    }
  });

  it('取消后不再返回候选', async () => {
    const world = buildTestWorld(worldConfig());
    const ctx = testContext();
    ctx.cancel();
    const result = await world.service.recommend(collectionRequest(), ctx);
    assert.equal(result.status, 'cancelled');
  });
});

describe('加入文库', () => {
  it('未显式确认时拒绝且不调用任何写入', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.addToLibrary(
      { work: P2, target: collectionRef(), confirmed: false },
      testContext(),
    );
    assert.equal(result.value?.status, 'denied');
    assert.match(result.value?.reason ?? '', /显式触发/);
    assert.equal(world.storage.added.length, 0);
    assert.equal(world.storage.linked.length, 0);
  });

  it('不在文库时创建条目并加入目标收藏夹', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.addToLibrary(
      { work: P2, target: collectionRef(), confirmed: true },
      testContext(),
    );
    assert.equal(result.value?.status, 'created');
    assert.equal(world.storage.added.length, 1);
    assert.equal(world.storage.added[0]?.identity.doi, '10.1000/p2');
    assert.equal(world.storage.linked.length, 0);
  });

  it('已在文库时直接入夹，不新建条目', async () => {
    const world = buildTestWorld(worldConfig());
    const result = await world.service.addToLibrary(
      { work: P1, target: collectionRef(), confirmed: true },
      testContext(),
    );
    assert.equal(result.value?.status, 'linked_existing');
    assert.equal(world.storage.added.length, 0, '不得新建重复条目');
    assert.equal(world.storage.linked.length, 1);
    assert.equal(world.storage.linked[0]?.item.itemKey, 'LIB00001');
  });

  it('库内查重命中时也走入夹而不是新建', async () => {
    const world = buildTestWorld(
      worldConfig({ libraryMatches: { 'doi:10.1000/p2': itemRef('EXIST001') } }),
    );
    const result = await world.service.addToLibrary(
      { work: P2, target: collectionRef(), confirmed: true },
      testContext(),
    );
    assert.equal(result.value?.status, 'linked_existing');
    assert.equal(world.storage.added.length, 0);
    assert.equal(world.storage.linked[0]?.item.itemKey, 'EXIST001');
  });

  it('缺少强标识符或置信度不足时拒绝写入', async () => {
    const world = buildTestWorld(worldConfig());
    const weak = makeWork({ doi: '10.1000/weak', title: 'Weak Match', confidence: 0.5 });
    const noIdentifier = makeWork({ title: 'No Identifier' });

    const weakResult = await world.service.addToLibrary(
      { work: weak, target: collectionRef(), confirmed: true },
      testContext(),
    );
    assert.equal(weakResult.value?.status, 'denied');
    assert.match(weakResult.value?.reason ?? '', /置信度/);

    const missingResult = await world.service.addToLibrary(
      { work: noIdentifier, target: collectionRef(), confirmed: true },
      testContext(),
    );
    assert.equal(missingResult.value?.status, 'denied');
    assert.match(missingResult.value?.reason ?? '', /强标识符/);
    assert.equal(world.storage.added.length, 0);
    assert.equal(world.storage.linked.length, 0);
  });
});

describe('推荐：候选回绑文库条目', () => {
  it('DOI 命中文库时把 item 回填到候选，避免显示“不在文库”', async () => {
    const world = buildTestWorld(
      worldConfig({ libraryMatches: { 'doi:10.1000/p2': itemRef('LIBP0002') } }),
    );
    const result = await world.service.recommend(collectionRequest(), testContext());
    assert.equal(result.status, 'success');
    const candidate = result.value?.find((entry) => entry.work.doi === '10.1000/p2');
    assert.ok(candidate, 'P2 应出现在推荐结果中');
    assert.equal(candidate.work.item?.itemKey, 'LIBP0002', '候选应认出这篇文献已在文库');
  });
});
