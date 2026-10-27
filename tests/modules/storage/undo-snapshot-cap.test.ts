import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockJobContext, fixtureProvenance } from '../../../src/contracts/mocks/index.js';
import { CONTRACTS_VERSION } from '../../../src/contracts/version.js';
import { setup as storageSetup } from './helpers.js';

/**
 * 大记录不再保存撤销快照。
 *
 * 引文关系图动辄几十 KB，撤销快照会把它整份复制两遍；真实使用一周就攒出 9.8 MB
 * 没有任何入口能用的副本。这里确认：大记录返回 `undoToken: null`（明确不可撤销），
 * 业务记录与审计历史都照常写入。
 */
function setup() {
  const fixture = storageSetup();
  return { backend: fixture.backend, storage: fixture.storage, ctx: createMockJobContext() };
}

function citationGraph(edges: number) {
  const work = (index: number) => ({
    item: null,
    doi: `10.1234/edge-${index}`,
    pmid: null,
    arxivId: null,
    openAlexId: null,
    semanticScholarId: null,
    title: `Edge ${index} title`,
    authors: [],
    year: 2024,
    journal: { issn: null, issnL: null, title: 'Journal', aliases: [] },
    matchConfidence: 1,
    matchedBy: ['doi'],
  });
  return {
    identity: { ...work(0), doi: '10.1234/root', title: 'Root paper' },
    direction: 'references' as const,
    edges: Array.from({ length: edges }, (_, index) => ({
      citingWork: work(index),
      citedWork: work(index + 1),
      provenance: fixtureProvenance(),
      unresolved: false,
      unresolvedLabel: null,
    })),
    counts: [{ provider: 'mock', count: edges, fetchedAt: '2026-01-02T03:04:05.000Z' }],
    coverage: [],
    schemaVersion: CONTRACTS_VERSION,
  };
}

describe('撤销快照的大小上限', () => {
  it('大引文图写入不存撤销快照，undoToken 为 null，但记录与审计都在', async () => {
    const { backend, storage, ctx } = setup();
    const graph = citationGraph(400);
    assert.ok(JSON.stringify(graph).length > 64 * 1024, '用例数据要真的超过阈值');

    const written = await storage.writeCitationGraph(graph as never, ctx);
    assert.equal(written.value?.status, 'written');
    assert.equal(written.value?.undoToken, null, '不可撤销要明确返回 null');

    assert.ok(await backend.getRecord('citations', `doi:10.1234/root|references`), '业务记录照常写入');
    const history = await backend.listHistory(`record:citations:doi:10.1234/root|references`);
    assert.equal(history.length, 1, '审计历史照常记录');
    assert.equal(history[0]?.undoToken, null);
    assert.equal((await backend.getUndo('unused')), null);
  });

  it('小记录仍然保存撤销快照，可正常回滚', async () => {
    const { backend, storage, ctx } = setup();
    const small = citationGraph(2);
    const first = await storage.writeCitationGraph(small as never, ctx);
    assert.ok(first.value?.undoToken, '小记录保留撤销能力');

    const second = await storage.writeCitationGraph({ ...small, counts: [{ provider: 'mock', count: 9, fetchedAt: '2026-01-02T04:04:05.000Z' }] } as never, ctx);
    const undo = await storage.undo(second.value!.undoToken!, ctx);
    assert.equal(undo.value?.status, 'written');
    const restored = (await backend.getRecord('citations', `doi:10.1234/root|references`))?.payload as { counts: Array<{ count: number }> };
    assert.equal(restored.counts[0]?.count, 2, '撤销恢复到写入前的计数');
  });
});
