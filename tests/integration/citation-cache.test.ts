import assert from 'node:assert/strict';
import test from 'node:test';
import { citationRecord, type StoredCitationGraph } from '../../src/contracts/storage.js';
import { createMockJobContext, createMockServices } from '../../src/contracts/mocks/index.js';
import { fixtureIdentity, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { succeeded } from '../../src/contracts/results.js';
import { withSavedCitationGraphs } from '../../src/app/citation-cache.js';

const identity = fixtureIdentity({ doi: '10.1234/seed' });
const provenance = fixtureProvenance();
const edge = (doi: string | null) => ({ citingWork: fixtureIdentity({ doi }), citedWork: identity, provenance, unresolved: doi === null, unresolvedLabel: null });
const graph: StoredCitationGraph = { identity, direction: 'citations', edges: [edge('10.1234/OTHER'), edge('https://doi.org/10.1234/other'), edge(null)], counts: [{ provider: 'source', count: 800, fetchedAt: provenance.fetchedAt }], coverage: [{ provider: 'source', fetched: 3, exhausted: false, cursor: 'next', truncatedReason: 'budget' }], schemaVersion: '1.3.1' };

test('计数独立于 DOI 列表：800 次被引、去重一个 DOI，未知不按列表数补零', () => {
  assert.deepEqual(citationRecord(graph), { count: 800, doiList: ['10.1234/other'] });
  assert.equal(citationRecord({ ...graph, counts: [] }).count, null);
  assert.equal(citationRecord({ ...graph, counts: [{ ...graph.counts[0]!, count: 0 }] }).count, 0);
  const references = { ...graph, direction: 'references' as const, edges: graph.edges.map(value => ({ ...value, citingWork: identity, citedWork: value.citingWork })) };
  assert.deepEqual(citationRecord(references).doiList, ['10.1234/other']);
});

test('推荐读取已保存 DOI 关系，保留不完整标记、预算与无 DOI 节点，不重复联网', async () => {
  const mock = createMockServices();
  mock.services.storage.readCitationGraph = async () => succeeded(graph, provenance);
  let requests = 0;
  mock.services.citations.fetchEdges = async () => { requests++; throw new Error('不应联网'); };
  const cached = withSavedCitationGraphs(mock.services.citations, mock.services.storage);
  const result = await cached.fetchEdges(identity, 'citations', { depth: 1, maxEdges: 10 }, createMockJobContext());
  assert.equal(result.status, 'partial');
  assert.equal(result.value?.edges.length, 3);
  assert.equal(result.value?.coverage[0]?.cursor, 'next');
  assert.equal(result.value?.budgetReached, true);
  assert.equal(requests, 0);
  const bounded = await cached.fetchEdges(identity, 'citations', { depth: 1, maxEdges: 1 }, createMockJobContext());
  assert.equal(bounded.value?.edges.length, 1);
  assert.equal(bounded.value?.coverage[0]?.exhausted, false);
});
