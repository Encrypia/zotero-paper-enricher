import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createTableSnapshotMetadata,
  hashTableContent,
  normalizeIssn,
  normalizeMetricSystem,
  normalizeQuartile,
  parseMetricsTable,
  validateTableSnapshotMetadata,
} from '../../../src/modules/metrics/table.js';
import { SAMPLE_CSV } from './fixtures.js';

describe('本地指标表：格式校验', () => {
  it('ISSN 格式与校验位', () => {
    assert.deepEqual(normalizeIssn('12345679'), { value: '1234-5679', issue: null });
    assert.deepEqual(normalizeIssn(' 1234-5679 '), { value: '1234-5679', issue: null });
    const format = normalizeIssn('12AB-5678');
    assert.equal(format.value, null);
    assert.match(format.issue ?? '', /格式无效/);
    const checksum = normalizeIssn('1234-5678');
    assert.equal(checksum.value, null);
    assert.match(checksum.issue ?? '', /校验位/);
    assert.deepEqual(normalizeIssn(''), { value: null, issue: null });
  });

  it('体系与分区归一化，未知体系被拒', () => {
    assert.equal(normalizeMetricSystem('JIF'), 'jif');
    assert.equal(normalizeMetricSystem('JCR Quartile'), 'jcr_quartile');
    assert.equal(normalizeMetricSystem('中科院大类'), 'cas_major');
    assert.equal(normalizeMetricSystem('CAS_Minor'), 'cas_minor');
    assert.equal(normalizeMetricSystem('impact-score'), null);
    assert.equal(normalizeQuartile('q1'), 'Q1');
    assert.equal(normalizeQuartile('二区'), '2区');
    assert.equal(normalizeQuartile('3 区'), '3区');
  });

  it('解析 CSV：多体系多学科保留为独立记录，缺失数值为 null', () => {
    const table = parseMetricsTable(SAMPLE_CSV);
    assert.equal(table.format, 'csv');
    assert.equal(table.issues.length, 0);
    assert.equal(table.rows.length, 6);
    const jifYears = table.rows
      .filter((row) => row.system === 'jif')
      .map((row) => row.metricYear)
      .sort();
    assert.deepEqual(jifYears, [2022, 2023]);
    const major = table.rows.filter((row) => row.system === 'cas_major');
    assert.equal(major.length, 2);
    assert.deepEqual(major.map((row) => row.subject).sort(), ['工程技术', '材料科学'].sort());
    assert.ok(major.every((row) => row.value === null));
    assert.ok(major.every((row) => row.quartile === '1区' || row.quartile === '2区'));
    const jcr = table.rows.find((row) => row.system === 'jcr_quartile');
    assert.equal(jcr?.quartile, 'Q1');
  });

  it('缺失值保持 null，真实 0 保持 0', () => {
    const table = parseMetricsTable(
      JSON.stringify([
        { issn: '1234-5679', system: 'jif', metric_year: 2023, value: 0 },
        { issn: '1234-5679', system: 'cas_major', metric_year: 2023, value: null, quartile: '1区' },
      ]),
    );
    assert.equal(table.format, 'json');
    assert.equal(table.rows[0]?.value, 0);
    assert.equal(table.rows[1]?.value, null);
  });

  it('坏 ISSN、坏年份、未知体系、非数字数值整行拒绝并带行号', () => {
    const table = parseMetricsTable(
      [
        'ISSN,体系,年份,数值',
        '1234-5678,jif,2023,1',
        '1234-5679,impact,2023,1',
        '1234-5679,jif,20x3,1',
        '1234-5679,jif,2023,abc',
      ].join('\n'),
    );
    assert.equal(table.rows.length, 0);
    const messages = table.issues.map((item) => item.message).join('\n');
    assert.match(messages, /校验位/);
    assert.match(messages, /未知指标体系/);
    assert.match(messages, /指标年份无效/);
    assert.match(messages, /数值无效/);
    assert.ok(table.issues.every((item) => item.line !== null));
  });

  it('缺少期刊标识与重复维度被拒', () => {
    const missing = parseMetricsTable(['ISSN,刊名,体系,年份', ',,jif,2023'].join('\n'));
    assert.equal(missing.rows.length, 0);
    assert.match(missing.issues.map((item) => item.message).join('；'), /缺少期刊标识/);

    const duplicated = parseMetricsTable(
      ['ISSN,刊名,体系,年份,数值', '1234-5679,Example,jif,2023,1', '1234-5679,Example,jif,2023,1'].join('\n'),
    );
    assert.equal(duplicated.rows.length, 1);
    assert.match(duplicated.issues.map((item) => item.message).join('；'), /重复记录/);
  });

  it('表头缺 system 列时拒绝整表', () => {
    const table = parseMetricsTable(['ISSN,刊名,年份', '1234-5679,Example,2023'].join('\n'));
    assert.equal(table.rows.length, 0);
    assert.match(table.issues.map((item) => item.message).join('；'), /缺少必需列：system/);
  });

  it('CSV 引号内的逗号不会被拆列', () => {
    const table = parseMetricsTable(
      ['ISSN,刊名,体系,年份', '1234-5679,"Journal, Example",jif,2023'].join('\r\n'),
    );
    assert.equal(table.rows.length, 1);
    assert.equal(table.rows[0]?.title, 'Journal, Example');
  });

  it('JSON 顶层结构错误被拒绝', () => {
    const bad = parseMetricsTable('{"rows": "nope"}');
    assert.equal(bad.rows.length, 0);
    assert.match(bad.issues.map((item) => item.message).join('；'), /未知指标体系|缺少期刊标识/);
    const broken = parseMetricsTable('{not json');
    assert.equal(broken.rows.length, 0);
    assert.match(broken.issues[0]?.message ?? '', /JSON 解析失败/);
  });
});

describe('本地指标表：快照元数据', () => {
  it('prefs 只保存路径/时间/哈希/行数', () => {
    const metadata = createTableSnapshotMetadata('E:/data/metrics.csv', SAMPLE_CSV, '2026-01-02T03:04:05.000Z', 6);
    assert.deepEqual(Object.keys(metadata).sort(), ['contentHash', 'importedAt', 'path', 'rowCount']);
    assert.deepEqual(validateTableSnapshotMetadata(metadata), []);
    assert.equal(metadata.contentHash, hashTableContent(SAMPLE_CSV));
    assert.notEqual(hashTableContent(SAMPLE_CSV), hashTableContent(`${SAMPLE_CSV}\n`));
  });

  it('非法元数据被拒绝', () => {
    assert.throws(() => createTableSnapshotMetadata('', SAMPLE_CSV, '2026-01-02T03:04:05.000Z', 1), /路径/);
    assert.throws(() => createTableSnapshotMetadata('a.csv', SAMPLE_CSV, '2026', 1), /ISO 8601/);
    assert.throws(() => createTableSnapshotMetadata('a.csv', SAMPLE_CSV, '2026-01-02T03:04:05.000Z', -1), /rowCount/);

    const issues = validateTableSnapshotMetadata({
      path: 'a.csv',
      importedAt: '2026-99-99',
      contentHash: 'XYZ',
      rowCount: 1.5,
      body: '不该保存表体',
    });
    assert.ok(issues.length >= 4, JSON.stringify(issues));
    assert.ok(issues.some((item) => item.includes('未知字段')));
    assert.ok(issues.some((item) => item.includes('importedAt')));
    assert.ok(issues.some((item) => item.includes('contentHash')));
    assert.ok(issues.some((item) => item.includes('rowCount')));
  });
});
