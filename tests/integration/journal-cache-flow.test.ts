import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { createFieldSelection } from '../../src/ui/types.js';
import { latestJournalMetrics, mergeJournalMetrics } from '../../src/contracts/journal-cache.js';
import { metric } from '../ui/helpers.js';
import type { CustomHttpSource } from '../../src/contracts/settings.js';
import type { MetricSystem } from '../../src/contracts/metrics.js';
import { importDefaultTopList } from '../../src/app/default-top.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { createPrefsUiPreferenceStore } from '../../src/app/adapters/ui-prefs.js';
import { builtinTopLists } from '../../src/app/top-lists.js';
import { createJournalCatalog } from '../../src/app/journal-catalog.js';
import { createMemoryStorageBackend } from '../../src/modules/storage/backend.js';
import { setup as storageFixture } from '../modules/storage/helpers.js';

test('每刊每体系仅留最新年度，同年度多个学科保留，未知年份不覆盖已知', () => {
  const rows = [metric('jif', null, { metricYear: 2024, value: 9 }), metric('jif', null, { metricYear: 2025, value: 8 }), metric('jcr_quartile', 'Q3', { metricYear: 2024, subject: 'Old' }), metric('jcr_quartile', 'Q1', { metricYear: 2025, subject: 'Physics' }), metric('jcr_quartile', 'Q2', { metricYear: 2025, subject: 'Chemistry' }), metric('jif', null, { metricYear: null, value: 99 })];
  const latest = latestJournalMetrics(rows);
  assert.equal(latest.length, 3);
  assert.ok(latest.every(row => row.metricYear === 2025));
  assert.deepEqual(latest.filter(row => row.system === 'jcr_quartile').map(row => row.subject), ['Physics', 'Chemistry']);
  assert.equal(latestJournalMetrics([...rows, metric('jif', null, { metricYear: 2027, value: null })]).find(row => row.system === 'jif')?.metricYear, 2025, '未提供新数值时保留最新有效结果');
  const blank = { ...metric('jcr_quartile', '无'), provenance: { ...metric('jcr_quartile', null).provenance, fetchedAt: '2000-01-01T00:00:00Z' } };
  const filled = mergeJournalMetrics([blank], [metric('jcr_quartile', 'Q1')]);
  assert.equal(filled[0]?.quartile, 'Q1');
  assert.notEqual(filled[0]?.provenance.fetchedAt, blank.provenance.fetchedAt, '补入字段使用实际更新日期');
});

test('默认第一份内置Top名单独立保存，不凭空进入期刊表，后续清空名单不自动导入', async () => {
  const prefs = createMemoryPrefAccess();
  const store = createPrefsUiPreferenceStore(prefs);
  const lists = builtinTopLists();
  const added = await importDefaultTopList(prefs, store, lists);
  assert.equal(added, lists[0]!.journals.length);
  // 默认导入的是第一份内置名单（现在是 Nature Index 收录期刊，不是 1789 条的中科院表）。
  assert.equal(lists[0]!.scheme, 'nature_index');
  assert.equal(added, 177);
  const catalog = createJournalCatalog({ backend: { listRecords: async () => [], getRecord: async () => null }, knownJournals: async () => (await store.read()).topJournalList, topJournals: async () => (await store.read()).topJournalList });
  assert.equal((await catalog.list()).length, 0);
  assert.equal(await importDefaultTopList(prefs, store, lists), 0);
  await store.write({ ...(await store.read()), topJournalList: [] });
  assert.equal(await importDefaultTopList(prefs, store, lists), 0);
});

test('同名但 ISSN 冲突的期刊不能靠名称合并或错误填入', async () => {
  const backend = createMemoryStorageBackend();
  const fixture = storageFixture({ backend });
  const a = { issn: '0028-0836', issnL: null, title: 'Same Journal', aliases: [] };
  const b = { ...a, issn: '0036-8075' };
  await fixture.storage.writeMetrics({ journalKey: a.issn, journal: a, metrics: [metric('jif', null, { journal: a, value: 1 })], schemaVersion: '1.3.3' }, fixture.ctx);
  await fixture.storage.writeMetrics({ journalKey: b.issn, journal: b, metrics: [metric('jif', null, { journal: b, value: 2 })], schemaVersion: '1.3.3' }, fixture.ctx);
  const catalog = createJournalCatalog({ backend });
  assert.equal((await catalog.list()).length, 2);
  assert.equal(await catalog.read('Same Journal'), null);
  const ambiguous = await fixture.storage.writeMetrics({ journalKey: 'Same Journal', journal: { ...a, issn: null }, metrics: [], schemaVersion: '1.3.3' }, fixture.ctx);
  assert.equal(ambiguous.status, 'failed');
  assert.equal((await catalog.read(a))?.metrics[0]?.value, 1);
});

const source = (field: 'if' | 'partition'): CustomHttpSource => ({ id: `fixture-${field}`, moduleId: 'metrics', field, label: field, urlTemplate: `https://example.invalid/${field}?issn={issn}`, method: 'GET', headers: {}, credentialRef: null, responsePath: 'data', timeoutMs: 1000, enabled: true, order: 0 });

test('多文献同刊只查询缺失体系；旧缓存无过期，按 ISSN/别名匹配，更新仅保留最新年度', async () => {
  const title = 'Shared Journal';
  const zotero = createFakeZotero({ items: ['A', 'B', 'C'].map((key, index) => ({ key, fields: { title: `Paper ${key}`, DOI: `10.1234/${key}`, publicationTitle: title, ISSN: '1234-5679', date: String(2010 + index) } })) });
  zotero.Prefs!.set('paper-enricher.sources.if', JSON.stringify([source('if')]));
  zotero.Prefs!.set('paper-enricher.sources.partition', JSON.stringify([source('partition')]));
  zotero.Prefs!.set('paper-enricher.ui.preferences', JSON.stringify({ topJournalList: [title] }));
  const calls = { if: 0, partition: 0 };
  let year = 2025;
  const app = createPaperEnricherApp({ zotero, disabledModules: ['agent'], http: {
    getJson: async () => { throw new Error('仅使用 request'); },
    request: async url => {
      const field = url.includes('/if?') ? 'if' : 'partition';
      calls[field]++;
      const systems: MetricSystem[] = field === 'if' ? ['jif'] : ['jcr_quartile', 'cas_major', 'cas_minor'];
      return { url, status: 200, headers: {}, body: JSON.stringify({ data: systems.map(system => ({ issn: '1234-5679', title, system, metric_year: year, value: system === 'jif' ? 99 : null, quartile: system === 'jcr_quartile' ? 'Q1' : system === 'jif' ? null : '1区' })) }) };
    },
  } });
  await app.start();
  const ctx = app.createJobContext('journal-cache-flow', new AbortController().signal);
  try {
    const journal = (await app.services.identity.resolve({ libraryId: 1, itemKey: 'A' }, ctx)).value!.journal;
    const old = { ...metric('jif', null, { journal, metricYear: 2023, value: 7 }), provenance: { ...metric('jif', null).provenance, fetchedAt: '2000-01-01T00:00:00Z' } };
    await app.services.storage.writeMetrics({ journalKey: '12345679', journal: { ...journal, aliases: ['Shared Alias'] }, metrics: [old], schemaVersion: '1.3.3' }, ctx);
    const controller = createScanController({ services: app.services, journalCache: app.journalCatalog, initialScope: { mode: 'selected_items', items: ['A','B','C'].map(itemKey => ({ libraryId: 1, itemKey })), collection: null }, initialFields: createFieldSelection({ abstract: false, fulltext: false, citations: false, affiliation: false }) });
    await controller.fillGaps();
    assert.deepEqual(calls, { if: 0, partition: 1 }, 'IF 不重复查询；首篇补分区后后两篇直接复用');
    assert.equal(controller.state.rows.length, 3);
    assert.ok(controller.state.rows.every(row => row.stored.metrics.find(metric => metric.system === 'jif')?.value === 7));
    const entries = await app.journalCatalog.list();
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.top, true);
    assert.equal((await app.journalCatalog.read('Shared Alias'))?.metrics.find(metric => metric.system === 'jif')?.value, 7);
    year = 2026;
    await app.services.metrics.lookupJournal(journal, [], ctx, { forceRefresh: true });
    let saved = await app.journalCatalog.read(journal);
    assert.ok(saved!.metrics.filter(metric => metric.system !== 'other').every(metric => metric.metricYear === 2026));
    year = 2024;
    await app.services.metrics.lookupJournal(journal, [], ctx, { forceRefresh: true });
    saved = await app.journalCatalog.read(journal);
    assert.ok(saved!.metrics.filter(metric => metric.system !== 'other').every(metric => metric.metricYear === 2026), '旧年度响应不能降级缓存');
    assert.equal((await app.journalCatalog.list()).length, 1);
  } finally { await app.stop(); }
});
