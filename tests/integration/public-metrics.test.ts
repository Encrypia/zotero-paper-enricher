import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicMetricsProvider } from '../../src/app/public-metrics.js';
import { loadPublicMetricsData } from '../../src/app/public-metrics-data.js';
import { createLiveMetrics } from '../../src/app/live-metrics.js';
import { createTopResolver } from '../../src/modules/metrics/index.js';
import { createMockServices, createMockJobContext } from '../../src/contracts/mocks/index.js';

test('默认年度表按电子 ISSN 命中 IF 和多学科分区，明确版本及来源', async () => {
  const provider = createPublicMetricsProvider(loadPublicMetricsData);
  const outcome = await provider.lookup({ journal: { title: 'Molecular Cell', issn: '1097-4164', issnL: null, aliases: [] }, years: [], ctx: createMockJobContext() });
  assert.equal(outcome.status, 'ok');
  assert.equal(outcome.drafts.find(metric => metric.system === 'jif')?.value, 16);
  assert.equal(outcome.drafts.filter(metric => metric.system === 'jcr_quartile').length, 2);
  assert.equal(outcome.drafts.find(metric => metric.system === 'cas_major')?.quartile, '1区');
  assert.equal(outcome.drafts.filter(metric => metric.system === 'cas_minor').length, 2);
  assert.ok(outcome.drafts.every(metric => metric.metricYear === 2025 && metric.publishedVersion?.includes('公开转载') && metric.provenance.sourceUrl?.startsWith('https://')));
  assert.ok(outcome.drafts.every(metric => metric.matchEvidence.matchedBy === 'issn' && metric.matchEvidence.matchedValue === '1097-4164'));
  const old = await provider.lookup({ journal: { title: 'Molecular Cell', issn: '1097-4164', issnL: null, aliases: [] }, years: [2020], ctx: createMockJobContext() });
  assert.equal(old.drafts.length, 0, '不将年度快照冒充其他年份');
});

test('已知标识不匹配时不按同名强行匹配；名称回退明确不确定', async () => {
  const provider = createPublicMetricsProvider(loadPublicMetricsData);
  const query = { journal: { title: 'Molecular Cell', issn: '1234-5679', issnL: null, aliases: [] }, years: [], ctx: createMockJobContext() };
  assert.equal((await provider.lookup(query)).drafts.length, 0);
  const name = await provider.lookup({ ...query, journal: { ...query.journal, issn: null } });
  assert.ok(name.drafts.length > 0 && name.drafts.every(metric => metric.uncertain));
  const conflict = await provider.lookup({ ...query, journal: { ...query.journal, issn: '1097-2765', issnL: '0003-2700' } });
  assert.equal(conflict.drafts.length, 0, '两个期刊标识冲突时拒绝');
});

test('运行时无自定义接口也能查询默认表；字段关闭后不偷查该字段', async () => {
  const { services } = createMockServices(); let writes = 0;
  const metrics = createLiveMetrics({ fallback: createPublicMetricsProvider(loadPublicMetricsData), sources: () => [], settings: services.settings, top: createTopResolver(), resolveCredential: async () => { throw new Error('本地表不应读密钥'); },
    http: { request: async () => { throw new Error('本地表不应联网'); }, getJson: async () => { throw new Error('本地表不应联网'); } },
    storage: { ...services.storage, writeMetrics: async (...args) => { writes++; return services.storage.writeMetrics(...args); } },
  });
  const journal = { title: 'Applied and Environmental Microbiology', issn: '0099-2240', issnL: null, aliases: [] };
  const result = await metrics.lookupJournal(journal, [], createMockJobContext());
  assert.equal(result.status, 'success'); assert.equal(result.value?.find(metric => metric.system === 'jif')?.value, 4.2); assert.equal(writes, 1);
  assert.doesNotMatch(result.note ?? '', /未配置IF数据源/);
  const settings = services.settings;
  settings.readModule = async () => ({ moduleId: 'metrics', fields: [{ field: 'if', enabled: false, providers: [], template: null }], updatedAt: new Date().toISOString(), schemaVersion: '1' });
  const disabled = await metrics.lookupJournal(journal, [], createMockJobContext());
  assert.equal(disabled.value?.some(metric => metric.system === 'jif'), false);
});
