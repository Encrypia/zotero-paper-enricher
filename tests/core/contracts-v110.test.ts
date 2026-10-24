import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createProviderSetting,
  enabledProviders,
  extractByPath,
  fillUrlTemplate,
  normalizeProviderOrder,
  resolveDisplayPreference,
  shouldAnnotateSource,
  validateCustomHttpSource,
  type CustomHttpSource,
} from '../../src/contracts/settings.js';
import {
  DEFAULT_METRIC_TEMPLATE,
  renderImpactFactor,
  renderMetricDisplay,
  renderTopBadge,
  topState,
  validateMetricTemplate,
  type JournalMetric,
} from '../../src/contracts/metrics.js';
import {
  dedupeAffiliations,
  formatCountryLabel,
  formatInstitutionLabel,
  type AffiliationRecord,
} from '../../src/contracts/affiliation.js';
import {
  DEFAULT_RECOMMENDATION_WEIGHTS,
  validateRecommendationWeights,
} from '../../src/contracts/recommendations.js';
import { isConfirmedForSend } from '../../src/contracts/ai.js';
import { fixtureIdentity, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';

const provenance = fixtureProvenance({ provider: 'test' });

function metric(patch: Partial<JournalMetric> & Pick<JournalMetric, 'system'>): JournalMetric {
  const base: JournalMetric = {
    journal: fixtureIdentity().journal,
    system: 'other',
    metricName: 'metric',
    metricYear: 2023,
    publishedVersion: null,
    subject: null,
    value: null,
    quartile: null,
    topJournal: null,
    provenance,
    matchEvidence: { matchedBy: 'issn', confidence: 0.95, matchedValue: '1234-5678' },
    uncertain: false,
  };
  return { ...base, ...patch, metricName: patch.metricName ?? patch.system };
}

describe('契约版本', () => {
  it('v1.1.0 引入的来源与显示契约仍生效', () => {
    assert.match(CONTRACTS_VERSION, /^\d+\.\d+\.\d+$/);
  });
});

describe('来源开关与顺序', () => {
  it('顺序归一化为 0..n-1，重复序号不会保留', () => {
    const providers = [
      createProviderSetting({ id: 'b', label: 'B', order: 5 }),
      createProviderSetting({ id: 'a', label: 'A', order: 1 }),
      createProviderSetting({ id: 'c', label: 'C', order: 5 }),
    ];
    assert.deepEqual(
      normalizeProviderOrder(providers).map((provider) => [provider.id, provider.order]),
      [
        ['a', 0],
        ['b', 1],
        ['c', 2],
      ],
    );
  });

  it('只把启用的来源纳入顺序', () => {
    const field = {
      field: 'abstract' as const,
      enabled: true,
      providers: [
        createProviderSetting({ id: 'crossref', label: 'Crossref', order: 0 }),
        createProviderSetting({ id: 'openalex', label: 'OpenAlex', order: 1, enabled: false }),
      ],
      template: null,
    };
    assert.deepEqual(
      enabledProviders(field).map((provider) => provider.id),
      ['crossref'],
    );
  });

  it('默认来源有数据时不标注，回退时才标注', () => {
    const order = ['crossref', 'openalex', 'pubmed'];
    assert.deepEqual(resolveDisplayPreference(order, (id) => id === 'crossref'), {
      selectedId: 'crossref',
      isFallback: false,
    });
    assert.deepEqual(resolveDisplayPreference(order, (id) => id === 'pubmed'), {
      selectedId: 'pubmed',
      isFallback: true,
    });
    assert.deepEqual(resolveDisplayPreference(order, () => false), { selectedId: null, isFallback: false });
    assert.equal(shouldAnnotateSource('crossref', order), false);
    assert.equal(shouldAnnotateSource('pubmed', order), true);
    assert.equal(shouldAnnotateSource(null, order), false);
  });
});

describe('自定义 HTTP 来源', () => {
  const base: CustomHttpSource = {
    id: 'my-lib',
    label: '学校图书馆',
    moduleId: 'abstract',
    field: 'abstract',
    urlTemplate: 'https://api.example.edu/abstract?doi={doi}',
    method: 'GET',
    headers: {},
    credentialRef: 'cred-1',
    responsePath: 'data.abstract',
    timeoutMs: 15000,
    enabled: true,
    order: 0,
  };

  it('https + 占位符 + 路径 通过校验', () => {
    assert.deepEqual(validateCustomHttpSource(base), []);
  });

  it('拒绝 http、内嵌凭据、未知占位符与空路径', () => {
    assert.ok(validateCustomHttpSource({ ...base, urlTemplate: 'http://a.example/{doi}' }).some((issue) => issue.includes('https')));
    assert.ok(
      validateCustomHttpSource({ ...base, urlTemplate: 'https://user:pass@a.example/{doi}' }).some((issue) =>
        issue.includes('用户名或密码'),
      ),
    );
    assert.ok(validateCustomHttpSource({ ...base, urlTemplate: 'https://a.example/{nope}' }).some((issue) => issue.includes('未知占位符')));
    assert.ok(validateCustomHttpSource({ ...base, urlTemplate: 'https://a.example/fixed' }).some((issue) => issue.includes('至少')));
    assert.ok(validateCustomHttpSource({ ...base, responsePath: '  ' }).some((issue) => issue.includes('路径')));
  });

  it('模板填充会编码并报告缺失字段', () => {
    const filled = fillUrlTemplate('https://x.example/{doi}?t={title}', { doi: '10.1/a b', title: null });
    assert.equal(filled.url, 'https://x.example/10.1%2Fa%20b?t=');
    assert.deepEqual(filled.missing, ['title']);
  });

  it('路径取值支持点号与下标', () => {
    const payload = { data: { items: [{ text: 'A' }, { text: 'B' }] } };
    assert.equal(extractByPath(payload, 'data.items[1].text'), 'B');
    assert.equal(extractByPath(payload, 'data.items[5].text'), undefined);
    assert.equal(extractByPath(payload, 'data.missing'), undefined);
  });
});

describe('指标显示', () => {
  it('默认模板为 D2，且不接受 {jif}', () => {
    assert.equal(DEFAULT_METRIC_TEMPLATE, '{cas_major}，{cas_minor}，JCR {jcr_quartile}');
    assert.deepEqual(validateMetricTemplate(DEFAULT_METRIC_TEMPLATE), []);
    assert.ok(validateMetricTemplate('{jif}').some((issue) => issue.includes('未知占位符')));
    assert.ok(validateMetricTemplate('  ').length > 0);
  });

  it('三个体系同时显示，缺失槽位显示 —', () => {
    const metrics = [
      metric({ system: 'cas_major', quartile: '1区' }),
      metric({ system: 'cas_minor', quartile: '2区', subject: '工程技术' }),
      metric({ system: 'jcr_quartile', quartile: 'Q1' }),
    ];
    assert.equal(renderMetricDisplay(metrics), '1区，2区，JCR Q1');
    assert.equal(renderMetricDisplay(metrics.slice(0, 2)), '1区，2区，JCR —');
    assert.equal(renderMetricDisplay([]), '—，—，—');
  });

  it('同体系多年份取最新', () => {
    const metrics = [
      metric({ system: 'cas_major', quartile: '2区', metricYear: 2022 }),
      metric({ system: 'cas_major', quartile: '1区', metricYear: 2024 }),
      metric({ system: 'cas_minor', quartile: '2区' }),
      metric({ system: 'jcr_quartile', quartile: 'Q1' }),
    ];
    assert.equal(renderMetricDisplay(metrics), '1区，2区，JCR Q1');
  });

  it('IF 独立显示一位小数，缺失为 —', () => {
    assert.equal(renderImpactFactor(metric({ system: 'jif', value: 12.34 })), 'IF 12.3');
    assert.equal(renderImpactFactor(metric({ system: 'jif', value: 0 })), 'IF 0.0');
    assert.equal(renderImpactFactor(metric({ system: 'jif', value: null })), '—');
    assert.equal(renderImpactFactor(null), '—');
  });

  it('top 是三态资格字段', () => {
    assert.equal(topState(metric({ system: 'cas_major', topJournal: true })), 'yes');
    assert.equal(topState(metric({ system: 'cas_major', topJournal: false })), 'no');
    assert.equal(topState(metric({ system: 'cas_major', topJournal: null })), 'unknown');
    assert.equal(topState(null), 'unknown');
    assert.equal(renderTopBadge('yes'), '🔥');
    assert.equal(renderTopBadge('no'), '');
    assert.equal(renderTopBadge('unknown'), '?');
  });
});

describe('机构与国家', () => {
  const record = (patch: Partial<AffiliationRecord>): AffiliationRecord => ({
    institutionName: 'Oak Ridge National Laboratory',
    rorId: null,
    countryCode: 'US',
    countryName: 'United States',
    rawText: null,
    isCorresponding: null,
    provenance,
    ...patch,
  });

  it('国家显示为 美国（US）', () => {
    assert.equal(formatCountryLabel('US'), '美国（US）');
    assert.equal(formatCountryLabel('CN'), '中国（CN）');
  });

  it('无代码回退来源国名，再无则显示未知', () => {
    assert.equal(formatCountryLabel(null, 'United States'), 'United States');
    assert.equal(formatCountryLabel(null, null), '未知');
  });

  it('机构行带国家；国家未知时只显示机构名', () => {
    assert.equal(formatInstitutionLabel(record({})), 'Oak Ridge National Laboratory（美国（US））');
    assert.equal(formatInstitutionLabel(record({ countryCode: null, countryName: null })), 'Oak Ridge National Laboratory');
  });

  it('按机构名 + 国家去重，保留首次出现', () => {
    const deduped = dedupeAffiliations([
      record({}),
      record({ institutionName: 'oak ridge national laboratory' }),
      record({ institutionName: 'University of Limoges', countryCode: 'FR' }),
    ]);
    assert.equal(deduped.length, 2);
    assert.equal(deduped[1]?.institutionName, 'University of Limoges');
  });
});

describe('推荐权重与发送确认', () => {
  it('默认五项权重之和为 1', () => {
    assert.deepEqual(validateRecommendationWeights(DEFAULT_RECOMMENDATION_WEIGHTS), []);
  });

  it('权重和不为 1 或出现负数时报错', () => {
    assert.ok(validateRecommendationWeights({ collection_link: 0.5 }).some((issue) => issue.includes('之和')));
    assert.ok(validateRecommendationWeights({ collection_link: -1, keyword_match: 2 }).some((issue) => issue.includes('非负')));
  });

  it('没有预览确认时不得发送', () => {
    const request = {
      task: 'notes' as const,
      systemPrompt: 'sys',
      materials: [],
      schemaName: 'note',
      schema: {},
      maxOutputTokens: null,
      cacheKey: null,
      maxInputCharacters: null,
    };
    assert.equal(isConfirmedForSend(request), false);
    assert.equal(isConfirmedForSend({ ...request, confirmation: { previewId: 'p1', confirmedAt: '2026-01-02T03:04:05.000Z' } }), true);
    assert.equal(isConfirmedForSend({ ...request, confirmation: { previewId: '  ', confirmedAt: '2026-01-02T03:04:05.000Z' } }), false);
    assert.equal(isConfirmedForSend({ ...request, confirmation: { previewId: 'p1', confirmedAt: 'bad' } }), false);
  });
});
