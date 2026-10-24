import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createJournalCatalog } from '../../src/app/journal-catalog.js';
import { isJournalCacheFresh, summarizeJournal } from '../../src/ui/journal-catalog.js';
import { fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { metric } from './../ui/helpers.js';

const NOW = Date.parse('2026-06-01T00:00:00.000Z');

function record(key: string, metrics: unknown[]) {
  return { key, payload: { journalKey: key, metrics, schemaVersion: '1.0.0' } };
}

function backend(records: Array<{ key: string; payload: unknown }>) {
  return {
    async listRecords() {
      return records;
    },
    async getRecord(_kind: 'metrics', key: string) {
      return records.find((entry) => entry.key === key) ?? null;
    },
  };
}

function journalMetric(system: Parameters<typeof metric>[0], quartile: string | null, patch = {}) {
  return metric(system, quartile, {
    metricYear: 2025,
    provenance: fixtureProvenance({ provider: 'mock', fetchedAt: '2026-05-01T00:00:00.000Z' }),
    ...patch,
  });
}

describe('期刊信息目录', () => {
  it('聚合分区、IF 与 Top，优先中科院大类', () => {
    const entry = summarizeJournal('1234-5678', [
      journalMetric('jcr_quartile', 'Q1'),
      journalMetric('cas_major', '1区'),
      journalMetric('jif', null, { value: 9.8, metricName: 'JIF' }),
    ] as never);
    assert.equal(entry.quartile, '1区');
    assert.equal(entry.quartileSystem, 'cas_major');
    assert.equal(entry.impactFactor, 9.8);
    assert.equal(entry.metricCount, 3);
    assert.equal(entry.updatedAt, '2026-05-01T00:00:00.000Z');
  });

  it('缓存新鲜度：超过有效期或没有时间戳都算过期', () => {
    assert.equal(isJournalCacheFresh('2026-05-01T00:00:00.000Z', NOW), true);
    assert.equal(isJournalCacheFresh('2024-01-01T00:00:00.000Z', NOW), false);
    assert.equal(isJournalCacheFresh(null, NOW), false);
    assert.equal(isJournalCacheFresh('不太像时间', NOW), false);
  });

  it('list 按期刊名排序，跳过没有指标的记录', async () => {
    const catalog = createJournalCatalog({
      backend: backend([
        record('b', [journalMetric('cas_major', '2区', { journal: { issn: 'b', issnL: null, title: 'Beta', aliases: [] } })]),
        record('a', [journalMetric('cas_major', '1区', { journal: { issn: 'a', issnL: null, title: 'Alpha', aliases: ['简称A'] } })]),
        record('empty', []),
      ]) as never,
      now: () => NOW,
    });
    const entries = await catalog.list();
    assert.deepEqual(entries.map((entry) => entry.title), ['Alpha', 'Beta']);
    assert.deepEqual(entries[0]?.aliases, ['简称A']);
  });

  it('freshMetrics 命中返回副本，过期返回 null', async () => {
    const metrics = [journalMetric('cas_major', '1区')];
    const fresh = createJournalCatalog({ backend: backend([record('k', metrics)]) as never, now: () => NOW });
    const cached = await fresh.freshMetrics('k');
    assert.equal(cached?.length, 1);
    assert.notEqual(cached, metrics, '返回副本，避免调用方改到缓存');

    const stale = createJournalCatalog({
      backend: backend([record('k', metrics)]) as never,
      now: () => NOW + 400 * 24 * 60 * 60 * 1000,
    });
    assert.equal(await stale.freshMetrics('k'), null);
    assert.equal(await fresh.freshMetrics('missing'), null);
  });
});
