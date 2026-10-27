import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyTopResolution, reapplyTopFlags } from '../../src/app/top-reapply.js';
import { createJournalIdentity, type JournalIdentity } from '../../src/contracts/identity.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { succeeded } from '../../src/contracts/results.js';
import type { JournalMetric } from '../../src/contracts/metrics.js';
import type { StoredMetricSet } from '../../src/contracts/storage.js';
import { createTopResolver } from '../../src/modules/metrics/index.js';

const provenance = fixtureProvenance({ provider: 'crossref' });

function journal(title: string): JournalIdentity {
  return createJournalIdentity({ title, issn: '1234-5678' });
}

function metric(title: string, top: boolean | null, system: JournalMetric['system'] = 'jif'): JournalMetric {
  return {
    journal: journal(title),
    system,
    metricName: system === 'other' ? 'Top' : system,
    metricYear: system === 'other' ? null : 2025,
    publishedVersion: system === 'other' ? null : '2025',
    subject: null,
    value: system === 'jif' ? 7 : null,
    quartile: null,
    topJournal: top,
    provenance,
    matchEvidence: { matchedBy: 'issn', confidence: 1, matchedValue: '1234-5678' },
    uncertain: false,
  };
}

const resolver = createTopResolver({
  userTop: [{ issn: null, issnL: null, title: 'Nature' }],
  userListLoaded: true,
});

describe('Top 名单改动后重算已存指标的 Top 标识', () => {
  it('名单里没有该期刊时，去掉 TOP 并删掉 Top 伪记录', () => {
    const metrics = [metric('Nature', true), metric('Nature', true, 'other')];
    const next = applyTopResolution(journal('Nature'), metrics, resolver.resolve(journal('学术期刊')));
    assert.ok(next);
    assert.equal(next.some((entry) => entry.system === 'other' && entry.metricName === 'Top'), false);
    assert.deepEqual(next.map((entry) => entry.topJournal), [false]);
  });

  it('名单里有该期刊时补上 Top 伪记录', () => {
    const metrics = [metric('Nature', false)];
    const next = applyTopResolution(journal('Nature'), metrics, resolver.resolve(journal('Nature')));
    assert.ok(next);
    assert.equal(next[0]?.topJournal, true);
    const top = next.find((entry) => entry.system === 'other' && entry.metricName === 'Top');
    assert.equal(top?.topJournal, true);
    assert.equal(top?.provenance.provider, 'local-top-list');
  });

  it('已经一致时不产生写入', () => {
    const metrics = [metric('Nature', false)];
    assert.equal(applyTopResolution(journal('学术期刊'), metrics, resolver.resolve(journal('学术期刊'))), null);
  });

  it('未知判定（没有名单）时不动', () => {
    const empty = createTopResolver({});
    const metrics = [metric('Nature', false)];
    assert.equal(applyTopResolution(journal('Nature'), metrics, empty.resolve(journal('Nature'))), null);
  });

  it('批量重算只写变化过的期刊，并返回统计', async () => {
    const wrote: StoredMetricSet[] = [];
    const changed: StoredMetricSet = {
      journalKey: 'k:changed',
      journal: journal('学术期刊'),
      metrics: [metric('学术期刊', true), metric('学术期刊', true, 'other')],
      schemaVersion: '1.3.3',
    };
    const unchanged: StoredMetricSet = {
      journalKey: 'k:same',
      journal: journal('另一种期刊'),
      metrics: [metric('另一种期刊', false)],
      schemaVersion: '1.3.3',
    };
    const outcome = await reapplyTopFlags({
      source: {
        listRecords: async () => [
          { key: 'k:changed', payload: changed },
          { key: 'k:same', payload: unchanged },
        ],
      },
      resolver,
      writeMetrics: async (metrics) => {
        wrote.push(metrics);
        return succeeded(
          { status: 'written', writtenFields: ['metrics'], reason: null, conflictPreview: null, undoToken: null },
          provenance,
        );
      },
      createContext: (jobId) => createMockJobContext({ jobId }),
    });

    assert.equal(outcome.total, 2);
    assert.equal(outcome.updated, 1, '只有从名单里删掉的那篇需要更新');
    assert.equal(wrote.length, 1);
    assert.equal(wrote[0]?.journalKey, 'k:changed');
    assert.deepEqual(wrote[0]?.metrics.map((entry) => entry.topJournal), [false,false]);

    // 再跑一次：已写回的记录与新名单一致，不应再写。
    const again = await reapplyTopFlags({
      source: {
        listRecords: async () => [
          { key: 'k:changed', payload: { ...changed, metrics: wrote[0]!.metrics } },
          { key: 'k:same', payload: unchanged },
        ],
      },
      resolver,
      writeMetrics: async () => {
        throw new Error('内容一致时不应写入');
      },
      createContext: (jobId) => createMockJobContext({ jobId }),
    });
    assert.equal(again.updated, 0);
  });
});
