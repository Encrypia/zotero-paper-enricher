import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMetricDisplayFields } from '../../../src/modules/metrics/display.js';
import { createTopListEntry, createTopResolver, builtInTopExample, BUILTIN_TOP_LIST_LABEL, validateTopListEntries } from '../../../src/modules/metrics/top.js';
import { journalQuery, metricOf, TEST_ISSN } from './fixtures.js';

describe('三个显示字段分离', () => {
  it('top / partition / if 分别渲染，互不合并', () => {
    const rows = [
      metricOf({ system: 'cas_major', quartile: '1区', subject: '工程技术' }),
      metricOf({ system: 'cas_minor', quartile: '2区', subject: '材料科学' }),
      metricOf({ system: 'jcr_quartile', quartile: 'Q1' }),
      metricOf({ system: 'jif', value: 12.34, topJournal: true }),
    ];
    const fields = buildMetricDisplayFields(rows);
    assert.equal(fields.top, '🔥');
    assert.equal(fields.partition, '1区，2区，JCR Q1');
    assert.equal(fields.impactFactor, 'IF 12.3');
    assert.equal(fields.topState, 'yes');
  });

  it('已查询但无数据：分区 —，—，—，IF —', () => {
    const fields = buildMetricDisplayFields([]);
    assert.equal(fields.partition, '—，—，—');
    assert.equal(fields.impactFactor, '—');
    assert.equal(fields.top, '?');
  });

  it('自定义模板只影响分区字段', () => {
    const rows = [
      metricOf({ system: 'jcr_quartile', quartile: 'Q2', metricYear: 2022 }),
      metricOf({ system: 'jif', value: 3.456 }),
    ];
    const fields = buildMetricDisplayFields(rows, { template: '{metric_year} {jcr_quartile}' });
    assert.equal(fields.partition, '2022 Q2');
    assert.equal(fields.impactFactor, 'IF 3.5');
  });

  it('Top 未知与空值区分显示', () => {
    assert.equal(buildMetricDisplayFields([metricOf({ system: 'jif', value: 1 })]).top, '?');
    assert.equal(buildMetricDisplayFields([metricOf({ system: 'jif', value: 1, topJournal: false })]).top, '');
  });
});

describe('Top 列表判定', () => {
  const journal = journalQuery();
  const entry = createTopListEntry({ issn: TEST_ISSN });

  it('内置示例仅展示，不参与判定', () => {
    const example = builtInTopExample();
    assert.equal(example.label, BUILTIN_TOP_LIST_LABEL);
    assert.equal(example.affectsRanking, false);
    assert.equal(example.officialList, false);
    const resolver = createTopResolver({});
    assert.equal(resolver.resolve(journal).value, null);
  });

  it('用户列表命中为是，移除项优先为否', () => {
    const resolver = createTopResolver({ userTop: [entry] });
    assert.deepEqual(resolver.resolve(journal), { value: true, source: 'user', removed: false });

    const removed = createTopResolver({ userTop: [entry], userRemoved: [entry] });
    assert.deepEqual(removed.resolve(journal), { value: false, source: 'user', removed: true });
  });

  it('已加载列表但未命中为否；未加载为未知', () => {
    const loaded = createTopResolver({ userTop: [] });
    assert.equal(loaded.resolve(journal).value, false);

    const notLoaded = createTopResolver({ userListLoaded: false });
    assert.equal(notLoaded.resolve(journal).value, null);
  });

  it('外部标记参与并集', () => {
    const resolver = createTopResolver({ externalTop: [entry] });
    assert.deepEqual(resolver.resolve(journal), { value: true, source: 'external', removed: false });
    assert.equal(resolver.resolve(journalQuery({ issn: '0036-8075', issnL: null, title: 'Science' })).value, false);
  });

  it('超过 500 条或缺少标识给出问题', () => {
    const many = Array.from({ length: 501 }, () => entry);
    const issues = validateTopListEntries(many);
    assert.ok(issues.some((item) => item.includes('500')));

    const missing = validateTopListEntries([createTopListEntry()]);
    assert.ok(missing.some((item) => item.includes('缺少')));
  });
});
