import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkIdentity } from '../../src/contracts/identity.js';
import { fixtureItemRef } from '../../src/contracts/mocks/index.js';
import type { CandidateView, SeedView } from '../../src/ui/recommend-controller.js';
import {
  NETWORK_CAPACITY,
  buildRecommendationNetwork,
  layoutRecommendationNetwork,
} from '../../src/ui/recommend-network.js';

const SEED_KEY = 'S1';

const seed = (): SeedView => ({
  item: fixtureItemRef({ itemKey: SEED_KEY }),
  identity: createWorkIdentity({ item: fixtureItemRef({ itemKey: SEED_KEY }), doi: '10.1000/s1', title: '种子', year: 2020 }),
  label: SEED_KEY,
  coverage: 'none',
  hasKeywords: false,
  note: null,
  citationsCount: 10,
});

const candidate = (index: number): CandidateView => ({
  key: `C${index}`,
  work: createWorkIdentity({ doi: `10.1000/c${index}`, title: `候选 ${index}`, year: 2023 }),
  rank: index,
  score: 1,
  citationCount: 50 + index,
  status: 'not_in_library',
  statusLabel: '不在文库',
  tone: 'muted',
  reasons: [],
  missing: [],
  coverage: [],
  flags: [],
  algorithmVersion: 'test',
  // 每条候选都与种子有直接引用关系，因此图上会有一条边指向它。
  reasonFacts: [{ kind: 'cited_by_collection_item', direction: 'references', count: 1, relatedItemKeys: [SEED_KEY] }],
});

test('两批候选（10 篇）全部能落位：不会有节点被丢弃而边还指向它', () => {
  const candidates = Array.from({ length: 10 }, (_, index) => candidate(index + 1));
  const graph = buildRecommendationNetwork(
    { seeds: [seed()], candidates, visibleCount: candidates.length },
    { maxNodes: NETWORK_CAPACITY },
  );
  // 前提：这 10 条候选都产生了边，否则本用例测不到问题。
  assert.ok(graph.edges.length >= 10, `期望至少 10 条边，实际 ${graph.edges.length}`);

  const layout = layoutRecommendationNetwork(graph, 900);
  const ids = new Set(layout.nodes.map((node) => node.id));
  const missing = graph.nodes.filter((node) => !ids.has(node.id)).map((node) => node.id);
  assert.deepEqual(missing, [], `这些节点没有落位：${missing.join(', ')}`);

  for (const edge of graph.edges) {
    assert.ok(ids.has(edge.from), `边的起点没有落位：${edge.from}`);
    assert.ok(ids.has(edge.to), `边的终点没有落位：${edge.to}`);
  }
});

test('候选数超过右上边格位时仍全部画出来，而不是被静默丢掉', () => {
  const candidates = Array.from({ length: 10 }, (_, index) => candidate(index + 1));
  const graph = buildRecommendationNetwork(
    { seeds: [seed()], candidates, visibleCount: candidates.length },
    { maxNodes: NETWORK_CAPACITY },
  );
  const layout = layoutRecommendationNetwork(graph, 900);
  assert.equal(layout.nodes.length, graph.nodes.length);
  assert.equal(layout.nodes.filter((node) => node.candidate).length, 10);
});
