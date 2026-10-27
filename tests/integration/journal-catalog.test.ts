import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createJournalCatalog } from '../../src/app/journal-catalog.js';
import { summarizeJournal } from '../../src/ui/journal-catalog.js';
import { fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { metric } from './../ui/helpers.js';
import { createMemoryPrefAccess, readJsonPref } from '../../src/app/adapters/prefs.js';
import { createPrefsUiPreferenceStore, KNOWN_JOURNALS_KEY } from '../../src/app/adapters/ui-prefs.js';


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
  it('Top 名单和历史期刊名不生成空白期刊条目', async () => {
    const prefs = createMemoryPrefAccess();
    const store = createPrefsUiPreferenceStore(prefs);
    await store.write({ ...(await store.read()), topJournalList: ['Nature', 'Science', 'nature'] });
    const catalog = createJournalCatalog({ backend: backend([]),
      knownJournals: async () => readJsonPref<string[]>(prefs, KNOWN_JOURNALS_KEY, []),
      topJournals: async () => (await store.read()).topJournalList,
    });
    let journals = await catalog.list();
    assert.equal(journals.length, 0);
    assert.equal(await catalog.freshMetrics('Nature'), null);
    await store.write({ ...(await store.read()), topJournalList: [] });
    journals = await catalog.list();
    assert.equal(journals.length, 0);
  });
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


  it('list 按期刊名排序，跳过没有指标的记录', async () => {
    const catalog = createJournalCatalog({
      backend: backend([
        record('b', [journalMetric('cas_major', '2区', { journal: { issn: 'b', issnL: null, title: 'Beta', aliases: [] } })]),
        record('a', [journalMetric('cas_major', '1区', { journal: { issn: 'a', issnL: null, title: 'Alpha', aliases: ['简称A'] } })]),
        record('empty', []),
      ]) as never,
    });
    const entries = await catalog.list();
    assert.deepEqual(entries.map((entry) => entry.title), ['Alpha', 'Beta']);
    assert.deepEqual(entries[0]?.aliases, ['简称A']);
  });

  it('缓存永久有效，旧更新日期不会使缓存失效', async () => {
    const metrics = [journalMetric('cas_major', '1区')];
    const fresh = createJournalCatalog({ backend: backend([record('k', metrics)]) as never });
    const cached = await fresh.freshMetrics('k');
    assert.equal(cached?.length, 1);
    assert.notEqual(cached, metrics, '返回副本，避免调用方改到缓存');

    const stale = createJournalCatalog({
      backend: backend([record('k', metrics)]) as never,
    });
    assert.equal((await stale.freshMetrics('k'))?.length, 1);
    assert.equal(await fresh.freshMetrics('missing'), null);
  });
});
