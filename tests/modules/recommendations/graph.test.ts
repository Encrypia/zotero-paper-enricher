import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCandidates,
  collectionLinkStrength,
  workKeyOrTitle,
  type NeighborExpansion,
  type SeedGraph,
} from '../../../src/modules/recommendations/index.js';
import { makeEdge, makeWork } from './helpers.js';

const SEED_ONE = makeWork({ doi: '10.1000/s1', itemKey: 'SEED0001', title: 'Seed One', year: 2020 });
const SEED_TWO = makeWork({ doi: '10.1000/s2', itemKey: 'SEED0002', title: 'Seed Two', year: 2021 });

const R1 = makeWork({ doi: '10.1000/r1', title: 'Referenced One', year: 2018 });
const R2 = makeWork({ doi: '10.1000/r2', title: 'Referenced Two', year: 2017 });
const C1 = makeWork({ doi: '10.1000/c1', title: 'Citing One', year: 2022 });
const CO = makeWork({ doi: '10.1000/co', title: 'Co Cited', year: 2019 });
const SR = makeWork({ doi: '10.1000/sr', title: 'Shares Reference', year: 2016 });

function handBuiltGraph(): { graphs: SeedGraph[]; expansions: NeighborExpansion } {
  const graphs: SeedGraph[] = [
    {
      seed: SEED_ONE,
      references: [
        makeEdge(SEED_ONE, R1),
        makeEdge(SEED_ONE, R2),
        // 没有可解析标识的记录：只计数，不进入候选
        makeEdge(SEED_ONE, makeWork({ title: null }), { unresolved: true, label: '?. 2015. 未知' }),
        // 方向错误：references 要求 citingWork 是种子
        makeEdge(R1, SEED_ONE),
      ],
      citations: [makeEdge(C1, SEED_ONE), makeEdge(R2, SEED_ONE)],
    },
  ];
  const expansions: NeighborExpansion = {
    citingWorkReferences: new Map([[workKeyOrTitle(C1), [makeEdge(C1, CO)]]]),
    referencedWorkCitations: new Map([[workKeyOrTitle(R1), [makeEdge(SR, R1)]]]),
  };
  return { graphs, expansions };
}

describe('候选图的边方向', () => {
  it('种子引用某文献时方向是 references，被引时方向是 citations', () => {
    const { graphs, expansions } = handBuiltGraph();
    const result = buildCandidates({ seeds: [SEED_ONE], graphs, expansions });

    const r1 = result.candidates.find((candidate) => candidate.work.doi === '10.1000/r1');
    const c1 = result.candidates.find((candidate) => candidate.work.doi === '10.1000/c1');
    assert.ok(r1, '被种子的参考文献应成为候选');
    assert.ok(c1, '引用种子的作品应成为候选');

    const r1Fact = r1.reasons.find((reason) => reason.kind === 'cited_by_collection_item');
    assert.equal(r1Fact?.direction, 'references');
    assert.equal(r1Fact?.count, 1);
    assert.deepEqual(r1Fact?.relatedItemKeys, ['SEED0001']);

    const c1Fact = c1.reasons.find((reason) => reason.kind === 'cited_by_collection_item');
    assert.equal(c1Fact?.direction, 'citations');
    assert.equal(c1Fact?.count, 1);
  });

  it('方向不符的边被丢弃并计数，不会变成候选理由', () => {
    const { graphs } = handBuiltGraph();
    const result = buildCandidates({ seeds: [SEED_ONE], graphs });

    assert.equal(result.stats.inconsistentEdges, 1, '反向边必须计入不一致');
    assert.equal(result.stats.unresolvedEdges, 1, 'unresolved 边必须单独计数');

    // R1 只通过 S1 的参考文献出现，不应出现 citations 方向的理由
    const r1 = result.candidates.find((candidate) => candidate.work.doi === '10.1000/r1');
    assert.ok(r1);
    assert.equal(r1.reasons.filter((reason) => reason.direction === 'citations').length, 0);
  });

  it('种子自身不会被当成候选', () => {
    const { graphs } = handBuiltGraph();
    const result = buildCandidates({ seeds: [SEED_ONE], graphs });
    assert.equal(result.candidates.some((candidate) => candidate.work.doi === '10.1000/s1'), false);
  });
});

describe('共同被引与共享参考文献', () => {
  it('引用种子的作品同时引用的文献被标为共同被引，count 等于来源文献数', () => {
    const { graphs, expansions } = handBuiltGraph();
    const result = buildCandidates({ seeds: [SEED_ONE], graphs, expansions });
    const co = result.candidates.find((candidate) => candidate.work.doi === '10.1000/co');
    assert.ok(co, '共同被引文献应成为候选');
    const fact = co.reasons.find((reason) => reason.kind === 'co_cited');
    assert.equal(fact?.count, 1);
    assert.deepEqual(fact?.relatedItemKeys, ['SEED0001']);
    assert.equal(fact?.direction, null);
  });

  it('引用同一种子参考文献的作品被标为共享参考文献', () => {
    const { graphs, expansions } = handBuiltGraph();
    const result = buildCandidates({ seeds: [SEED_ONE], graphs, expansions });
    const sr = result.candidates.find((candidate) => candidate.work.doi === '10.1000/sr');
    assert.ok(sr, '文献耦合作品应成为候选');
    const fact = sr.reasons.find((reason) => reason.kind === 'shares_references');
    assert.equal(fact?.count, 1);
    assert.deepEqual(fact?.relatedItemKeys, ['SEED0001']);
  });

  it('没有扩展数据时不会凭空产生共同被引 / 共享参考文献', () => {
    const { graphs } = handBuiltGraph();
    const result = buildCandidates({ seeds: [SEED_ONE], graphs });
    assert.equal(result.candidates.some((candidate) => candidate.work.doi === '10.1000/co'), false);
    assert.equal(result.candidates.some((candidate) => candidate.work.doi === '10.1000/sr'), false);
  });
});

describe('候选去重', () => {
  it('同一作品同时出现在引用与被引方向时只保留一条，理由合并', () => {
    const { graphs } = handBuiltGraph();
    const result = buildCandidates({ seeds: [SEED_ONE], graphs });
    const r2 = result.candidates.filter((candidate) => candidate.work.doi === '10.1000/r2');
    assert.equal(r2.length, 1, '同一 DOI 只能出现一次');
    const first = r2[0];
    assert.ok(first);
    const directions = first.reasons
      .filter((reason) => reason.kind === 'cited_by_collection_item')
      .map((reason) => reason.direction)
      .sort();
    assert.deepEqual(directions, ['citations', 'references']);
  });

  it('同 DOI 但字段完整度不同的身份合并为一条，并保留更完整字段', () => {
    const sparse = makeWork({ doi: '10.1000/dup', title: null, year: null });
    const rich = makeWork({ doi: '10.1000/dup', title: 'Duplicate Work', year: 2015 });
    const graphs: SeedGraph[] = [
      {
        seed: SEED_ONE,
        references: [makeEdge(SEED_ONE, sparse)],
        citations: [makeEdge(rich, SEED_ONE), makeEdge(rich, SEED_ONE)],
      },
    ];
    const result = buildCandidates({ seeds: [SEED_ONE], graphs });
    const matches = result.candidates.filter((candidate) => candidate.work.doi === '10.1000/dup');
    assert.equal(matches.length, 1);
    const merged = matches[0];
    assert.ok(merged);
    assert.equal(merged.work.title, 'Duplicate Work', '合并后应保留更完整的题名');
    assert.equal(merged.reasons.length, 2, 'references 与 citations 各一条事实');
  });

  it('多个种子指向同一候选时，理由的收藏夹条目键去重后计数', () => {
    const shared = makeWork({ doi: '10.1000/shared', title: 'Shared Candidate' });
    const graphs: SeedGraph[] = [
      { seed: SEED_ONE, references: [makeEdge(SEED_ONE, shared)], citations: [] },
      { seed: SEED_TWO, references: [makeEdge(SEED_TWO, shared)], citations: [] },
    ];
    const result = buildCandidates({ seeds: [SEED_ONE, SEED_TWO], graphs });
    const candidate = result.candidates.find((entry) => entry.work.doi === '10.1000/shared');
    assert.ok(candidate);
    const fact = candidate.reasons.find((reason) => reason.kind === 'cited_by_collection_item');
    assert.equal(fact?.count, 2);
    assert.deepEqual(fact?.relatedItemKeys, ['SEED0001', 'SEED0002']);
    assert.equal(collectionLinkStrength(candidate.reasons), 2);
  });
});
