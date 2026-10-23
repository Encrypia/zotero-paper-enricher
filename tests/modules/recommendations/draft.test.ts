import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RecommendationRequest } from '../../../src/contracts/recommendations.js';
import { DEFAULT_RECOMMENDATION_BUDGET } from '../../../src/contracts/recommendations.js';
import {
  describeDraftCoverage,
  parseDraftCitationKey,
  resolveDraftCitations,
} from '../../../src/modules/recommendations/index.js';
import { buildTestWorld, collectionRef, itemRef, makeEdge, makeWork, testContext } from './helpers.js';

const SEED = makeWork({ doi: '10.1000/seed', itemKey: 'SEED0001', title: 'Seed Paper', year: 2020 });
const CITED = makeWork({ doi: '10.1000/cited', title: 'Already Cited Work', year: 2019 });
const FRESH = makeWork({ doi: '10.1000/fresh', title: 'Fresh Candidate Work', year: 2021 });

function request(overrides: Partial<RecommendationRequest> = {}): RecommendationRequest {
  return {
    mode: 'not_cited_in_draft',
    collection: null,
    includeSubcollections: false,
    seedItems: [itemRef('SEED0001')],
    excludeItems: [itemRef('SEED0001')],
    draftCitationKeys: null,
    budget: DEFAULT_RECOMMENDATION_BUDGET,
    ...overrides,
  };
}

describe('草稿引用清单解析', () => {
  it('支持竖线 / 分号 / 括号年份等常见写法', () => {
    assert.deepEqual(parseDraftCitationKey('Deep Learning | LeCun | 2015'), {
      raw: 'Deep Learning | LeCun | 2015',
      title: 'Deep Learning',
      author: 'LeCun',
      year: 2015,
    });
    assert.deepEqual(parseDraftCitationKey('Attention Is All You Need; Vaswani; 2017'), {
      raw: 'Attention Is All You Need; Vaswani; 2017',
      title: 'Attention Is All You Need',
      author: 'Vaswani',
      year: 2017,
    });
    assert.equal(parseDraftCitationKey('Graph Neural Networks (2019)')?.year, 2019);
    assert.equal(parseDraftCitationKey('Graph Neural Networks (2019)')?.title, 'Graph Neural Networks');
    assert.equal(parseDraftCitationKey('   '), null);
  });
});

describe('草稿覆盖率的计算', () => {
  const known = [CITED, FRESH];

  it('全部匹配时覆盖率为 1，判定可用', () => {
    const resolution = resolveDraftCitations(
      ['Already Cited Work | 2019', 'Fresh Candidate Work | 2021'],
      known,
      { minimumCoverage: 0.8 },
    );
    assert.equal(resolution.matched.length, 2);
    assert.equal(resolution.unmatched.length, 0);
    assert.equal(resolution.ratio, 1);
    assert.equal(resolution.sufficient, true);
    assert.equal(resolution.citedKeys.size, 2);
  });

  it('匹配不足时如实给出比例并判定不可用', () => {
    const resolution = resolveDraftCitations(
      ['Already Cited Work | 2019', '完全不同的另一篇论文标题 | 2001'],
      known,
      { minimumCoverage: 0.8 },
    );
    assert.equal(resolution.matched.length, 1);
    assert.equal(resolution.unmatched.length, 1);
    assert.equal(resolution.ratio, 0.5);
    assert.equal(resolution.sufficient, false);
    const text = describeDraftCoverage(resolution);
    assert.match(text, /可匹配 1\/2 条（50%/);
    assert.match(text, /疑似未被草稿引用/);
    assert.match(text, /不得判定为未引用/);
  });

  it('年份冲突不会被当成同一篇', () => {
    const resolution = resolveDraftCitations(['Already Cited Work | 2002'], known, {
      minimumCoverage: 0.8,
    });
    assert.equal(resolution.matched.length, 0);
    assert.equal(resolution.unmatched.length, 1);
  });

  it('无法匹配的条目计入未匹配，空行直接忽略', () => {
    const resolution = resolveDraftCitations(['   ', '某条无法匹配的引用'], known, {
      minimumCoverage: 0.8,
    });
    assert.equal(resolution.entries.length, 1, '空行不是条目');
    assert.equal(resolution.unmatched.length, 1);
    assert.equal(resolution.ratio, 0);
    assert.equal(resolution.sufficient, false);
  });
});

describe('not_cited_in_draft 模式', () => {
  it('未提供草稿清单时拒绝并说明，不声称「未被引用」', async () => {
    const world = buildTestWorld({
      identities: { SEED0001: SEED },
      edges: [makeEdge(SEED, FRESH)],
    });
    const result = await world.service.recommend(request({ draftCitationKeys: null }), testContext());

    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /未提供草稿引用清单/);
    assert.match(result.note ?? '', /不会用“未收录”代替“未引用”/);
    assert.equal(world.citations.fetchCalls.length, 0, '拒绝前不应发起任何引文请求');
  });

  it('空数组与 null 一样被拒绝', async () => {
    const world = buildTestWorld({ identities: { SEED0001: SEED }, edges: [makeEdge(SEED, FRESH)] });
    const result = await world.service.recommend(request({ draftCitationKeys: [] }), testContext());
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /草稿/);
  });

  it('覆盖充分时排除草稿已引用的候选，其余正常返回', async () => {
    const world = buildTestWorld({
      identities: { SEED0001: SEED },
      edges: [makeEdge(SEED, CITED), makeEdge(SEED, FRESH)],
    });
    const result = await world.service.recommend(
      request({ draftCitationKeys: ['Already Cited Work | 2019'] }),
      testContext(),
    );

    assert.equal(result.status, 'success', `不应降级：${result.note ?? ''}`);
    const dois = (result.value ?? []).map((item) => item.work.doi);
    assert.deepEqual(dois, ['10.1000/fresh'], '草稿已引用的候选被排除');
    const item = (result.value ?? [])[0];
    assert.ok(item);
    assert.equal(item.coverageNotes.some((note) => note.includes('疑似未被草稿引用')), false);
  });

  it('覆盖不足时降级为 partial，并把候选标为疑似未引用', async () => {
    const world = buildTestWorld({
      identities: { SEED0001: SEED },
      edges: [makeEdge(SEED, CITED), makeEdge(SEED, FRESH)],
      minimumDraftCoverage: 0.8,
    });
    const result = await world.service.recommend(
      request({
        draftCitationKeys: ['Already Cited Work | 2019', '完全无法匹配的条目 | 1999'],
      }),
      testContext(),
    );

    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /可匹配 1\/2 条（50%/);
    assert.match(result.note ?? '', /疑似/);
    const dois = (result.value ?? []).map((item) => item.work.doi);
    assert.deepEqual(dois, ['10.1000/fresh']);
    for (const item of result.value ?? []) {
      assert.ok(
        item.coverageNotes.some((note) => note.includes('疑似未被草稿引用')),
        '覆盖不足时每条候选都必须标注疑似',
      );
    }
  });

  it('收藏夹模式同样有草稿覆盖说明', async () => {
    const world = buildTestWorld({
      identities: { SEED0001: SEED },
      collectionItems: [itemRef('SEED0001')],
      edges: [makeEdge(SEED, FRESH)],
    });
    const result = await world.service.recommend(
      request({
        mode: 'not_cited_in_draft',
        collection: collectionRef(),
        seedItems: [],
        excludeItems: [],
        draftCitationKeys: ['Fresh Candidate Work | 2021'],
      }),
      testContext(),
    );
    assert.equal(result.status, 'not_found', '唯一候选已被草稿引用时应明确说明');
    assert.match(result.note ?? '', /草稿/);
  });
});
