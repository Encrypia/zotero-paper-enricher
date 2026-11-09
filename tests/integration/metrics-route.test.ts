import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveMetrics } from '../../src/app/live-metrics.js';
import { createTopResolver } from '../../src/modules/metrics/index.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import { createJournalIdentity } from '../../src/contracts/identity.js';
import type { StorageService } from '../../src/contracts/storage.js';
import type { MetricsProvider } from '../../src/modules/metrics/index.js';

function setup() {
  const mock = createMockServices();
  const writes: Array<{ journalKey: string; metrics: number }> = [];
  const storage = {
    async writeMetrics(payload: { journalKey: string; metrics: readonly unknown[] }) {
      writes.push({ journalKey: payload.journalKey, metrics: payload.metrics.length });
      return succeeded({ status: 'written' as const, writtenFields: [], reason: null, conflictPreview: null, undoToken: null }, { provider: 'storage', fetchedAt: '2026-01-01T00:00:00.000Z', schemaVersion: '1.0.0', method: 'manual-edit' } as never);
    },
  } as unknown as StorageService;
  const empty: MetricsProvider = {
    id: 'empty', label: '空来源', kind: 'builtin',
    availability: () => ({ available: true, reason: null }),
    async lookup() { return { status: 'empty' as const, drafts: [], error: null, note: null }; },
  };
  const service = createLiveMetrics({
    sources: () => [],
    settings: mock.services.settings,
    http: { getJson: async () => ({ status: 404, body: '{}' }), request: async () => ({ status: 404, headers: {}, body: '{}' }) } as never,
    top: createTopResolver(),
    resolveCredential: async () => null,
    storage,
    fallback: empty,
  });
  return { service, writes };
}

test('没有期刊标识（学位论文等）不查分区与影响因子，也不写期刊缓存', async () => {
  const { service, writes } = setup();
  const result = await service.lookupJournal(createJournalIdentity(), [], createMockJobContext());
  assert.equal(result.status, 'not_found');
  assert.match(result.note ?? '', /没有期刊标识/);
  assert.equal(writes.length, 0);
});

test('中文期刊查不到海外指标时不再往期刊目录写空记录', async () => {
  const { service, writes } = setup();
  const result = await service.lookupJournal(createJournalIdentity({ title: '计算机学报' }), [], createMockJobContext());
  assert.equal(result.status, 'not_found');
  assert.equal(writes.length, 0, '空指标不应落库');
});
