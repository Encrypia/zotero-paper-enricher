import assert from 'node:assert/strict';
import test from 'node:test';
import type { ItemRef } from '../../src/contracts/identity.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { notFound, succeeded } from '../../src/contracts/results.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { createFieldSelection } from '../../src/ui/types.js';

const provenance = fixtureProvenance({ provider: 'openalex' });
const item: ItemRef = fixtureItemRef({ itemKey: 'K1' });
const keywords = ['SERS', 'surface plasmon'];

function keywordOnlyFields() {
  return createFieldSelection({
    abstract: false, fulltext: false, citations: false, metrics: false, affiliation: false,
    keywords: true, columns: { keywords: true },
  });
}

function controllerFor(libraryTags: string[], written: string[][]) {
  const mock = createMockServices();
  mock.services.storage.resolveIdentity = async (ref: ItemRef) =>
    succeeded(fixtureIdentity({ item: ref, title: `文献 ${ref.itemKey}` }), provenance);
  mock.services.storage.readAbstract = async () =>
    succeeded({ text: null, provenance: null, schemaVersion: '1.0.0' }, provenance);
  mock.services.abstract.findKeywords = async () =>
    succeeded({ keywords: [...keywords], meshTerms: [], provenance, attempts: [] }, provenance);
  mock.services.metrics.lookupJournal = async () => notFound([], '测试不查指标');
  mock.services.storage.writeTags = async (_ref: ItemRef, tags: string[]) => {
    written.push([...tags]);
    // 真实库在写完标签后，条目上的 tags 立刻可见；后续重读必须拿到它们。
    libraryTags.push(...tags);
    return succeeded(
      { status: 'written', writtenFields: ['tags'], reason: null, conflictPreview: null, undoToken: null },
      provenance,
    );
  };
  return createScanController({
    services: mock.services,
    label: (ref: ItemRef) => `文献 ${ref.itemKey}`,
    now: () => '2026-11-12T00:00:00.000Z',
    localFacts: { '1/K1': { hasFulltext: false, journalTitle: '示例期刊', keywordTags: [] } },
    initialFields: keywordOnlyFields(),
    refreshLocalFacts: async () => ({
      hasFulltext: false,
      fulltextPages: null,
      tags: libraryTags.map(tag => ({ tag })),
    }),
    createContext: (jobId: string, signal: AbortSignal, onProgress: (update: Partial<import('../../src/contracts/jobs.js').JobProgress>) => void) =>
      createMockJobContext({ jobId, signal, reportProgress: onProgress }),
  });
}

test('写完关键词后行里仍显示关键词，已写入标签同步进 existingKeywords', async () => {
  const libraryTags: string[] = [];
  const written: string[][] = [];
  const controller = controllerFor(libraryTags, written);
  controller.setScope({ mode: 'selected_items', items: [item], collection: null });

  const state = await controller.fillGaps();
  const row = state.rows.find(entry => entry.item.itemKey === 'K1');
  assert.ok(row, '行必须还在');

  assert.deepEqual(written, [['pe/kw:SERS', 'pe/kw:surface plasmon']]);
  assert.equal(row.keywords.status, 'success', '关键词列不能被本地重读重置成 not_requested');
  assert.deepEqual(row.keywords.value?.keywords, keywords);
  assert.deepEqual(row.existingKeywords, keywords, '写库后的标签要反映到「已有关键词」上');
  controller.dispose();
});

test('刷新本地状态不会清空已查到的关键词列', async () => {
  const libraryTags: string[] = [];
  const written: string[][] = [];
  const controller = controllerFor(libraryTags, written);
  controller.setScope({ mode: 'selected_items', items: [item], collection: null });

  await controller.scan();
  await controller.refreshLocal();

  const row = controller.state.rows.find(entry => entry.item.itemKey === 'K1');
  assert.ok(row, '行必须还在');
  assert.equal(row.keywords.status, 'success', '本地刷新不得把关键词列清空');
  assert.deepEqual(row.keywords.value?.keywords, keywords);
  controller.dispose();
});
