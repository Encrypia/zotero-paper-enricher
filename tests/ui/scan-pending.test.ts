import assert from 'node:assert/strict';
import test from 'node:test';
import type { ItemRef } from '../../src/contracts/identity.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { notFound, succeeded } from '../../src/contracts/results.js';
import { createScanController } from '../../src/ui/scan-controller.js';

const provenance = fixtureProvenance({ provider: 'crossref' });
const items: ItemRef[] = [fixtureItemRef({ itemKey: 'K1' }), fixtureItemRef({ itemKey: 'K2' })];

test('PDF 待人工确认不阻塞补全：后面的条目继续跑，行里说明已进队列', async () => {
  const mock = createMockServices();
  mock.services.storage.resolveIdentity = async (ref: ItemRef) =>
    succeeded(fixtureIdentity({ item: ref, title: `文献 ${ref.itemKey}` }), provenance);
  mock.services.storage.readAbstract = async () =>
    succeeded({ text: null, provenance: null, schemaVersion: '1.0.0' }, provenance);
  mock.services.metrics.lookupJournal = async () => notFound([], '测试不查指标');
  const verified: string[] = [];
  const controller = createScanController({
    services: mock.services,
    label: (item: ItemRef) => `文献 ${item.itemKey}`,
    now: () => '2026-11-10T00:00:00.000Z',
    localFacts: {
      '1/K1': { hasFulltext: true, journalTitle: '示例期刊' },
      '1/K2': { hasFulltext: true, journalTitle: '示例期刊' },
    },
    verifyPdf: async (item: ItemRef) => {
      verified.push(item.itemKey);
      return { ok: false, message: 'PDF 待人工确认，已加入确认队列（第 1 位，不影响后面的条目）', hasPdf: true, pending: true };
    },
    createContext: (jobId: string, signal: AbortSignal, onProgress: (update: Partial<import('../../src/contracts/jobs.js').JobProgress>) => void) =>
      createMockJobContext({ jobId, signal, reportProgress: onProgress }),
  });
  controller.setScope({ mode: 'selected_items', items, collection: null });

  const state = await controller.fillGaps();
  assert.deepEqual(verified, ['K1', 'K2'], '两个条目都核对了，没有停在第一个确认上');
  const k1 = state.rows.find(row => row.item.itemKey === 'K1');
  assert.match(k1?.fieldMessages?.fulltext ?? '', /确认队列/);
  assert.equal(k1?.localFulltext, true, '待确认的 PDF 仍算本地有全文，只是暂时不读');
  controller.dispose();
});
