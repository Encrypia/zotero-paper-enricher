import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createJournalIdentity } from '../../../src/contracts/identity.js';
import type { JournalMetric, JournalMetricResult } from '../../../src/contracts/metrics.js';
import type { MetricsProvider } from '../../../src/modules/metrics/types.js';
import { createProviderError } from '../../../src/contracts/errors.js';
import { createServiceContainer } from '../../../src/core/container.js';
import { createNullLogger } from '../../../src/contracts/logging.js';
import { buildMetricDisplayFields, comparableMetrics } from '../../../src/modules/metrics/display.js';
import { createMetricsModule } from '../../../src/modules/metrics/module.js';
import { createLocalTableProvider } from '../../../src/modules/metrics/providers/local-table.js';
import { createMetricsService } from '../../../src/modules/metrics/service.js';
import { parseMetricsTable } from '../../../src/modules/metrics/table.js';
import { createTopListEntry } from '../../../src/modules/metrics/top.js';
import {
  AMBIGUOUS_TITLE_CSV,
  MISSING_VALUE_CSV,
  RENAMED_CSV,
  SAMPLE_CSV,
  SAME_NAME_CSV,
  TEST_ISSN,
  UNKNOWN_YEAR_CSV,
  journalQuery,
  testContext,
} from './fixtures.js';

function localService(csv: string, top?: Parameters<typeof createMetricsService>[0]['top']) {
  const table = parseMetricsTable(csv);
  assert.equal(table.issues.length, 0, `fixture 表不应有格式问题：${JSON.stringify(table.issues)}`);
  return createMetricsService({ providers: [createLocalTableProvider({ table })], top });
}

function records(result: JournalMetricResult): JournalMetric[] {
  assert.ok(result.value !== null, `expected value, got ${result.status}`);
  return result.value;
}

describe('指标服务：记录维度', () => {
  it('同刊多年份、多体系、同体系多学科都是独立记录', async () => {
    const service = localService(SAMPLE_CSV);
    const result = await service.lookupJournal(journalQuery(), [2022, 2023], testContext());
    assert.equal(result.status, 'success');
    assert.equal(result.attempts.length, 1);
    assert.equal(result.attempts[0]?.status, 'success');
    const rows = records(result);
    assert.equal(rows.length, 6);
    assert.deepEqual(
      [...new Set(rows.map((row) => row.system))].sort(),
      ['cas_major', 'cas_minor', 'jcr_quartile', 'jif'],
    );
    const majors = rows.filter((row) => row.system === 'cas_major');
    assert.equal(majors.length, 2);
    assert.notEqual(majors[0]?.subject, majors[1]?.subject);
    assert.ok(majors.every((row) => row.quartile !== 'Q1'));
    assert.ok(rows.every((row) => row.matchEvidence.matchedBy === 'issn'));
    assert.ok(rows.every((row) => row.uncertain === false));
    assert.ok(rows.every((row) => row.topJournal === null));
  });

  it('多年份取最新（Y1）用于显示，历史年份保留', async () => {
    const service = localService(SAMPLE_CSV);
    const rows = records(await service.lookupJournal(journalQuery(), [2022, 2023], testContext()));
    const fields = buildMetricDisplayFields(rows);
    assert.equal(fields.impactFactor, 'IF 6.1');
    assert.equal(fields.partition, '1区，2区，JCR Q1');
    assert.equal(fields.top, '?');
    assert.equal(rows.filter((row) => row.system === 'jif').length, 2);
  });

  it('年份过滤：只返回请求年份，丢弃项写入 partial 说明', async () => {
    const service = localService(SAMPLE_CSV);
    const result = await service.lookupJournal(journalQuery(), [2023], testContext());
    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /1 条记录不在请求年份内/);
    const jif = records(result).filter((row) => row.system === 'jif');
    assert.equal(jif.length, 1);
    assert.equal(jif[0]?.value, 6.1);
  });

  it('年份未知可入库但不参与分区比较，也不用抓取年份冒充', async () => {
    const service = localService(UNKNOWN_YEAR_CSV);
    const result = await service.lookupJournal(journalQuery(), [2023], testContext());
    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /年份未知/);
    const rows = records(result);
    const unknown = rows.find((row) => row.metricYear === null);
    assert.ok(unknown);
    assert.equal(unknown.uncertain, true);
    assert.equal(unknown.value, 7.5);
    assert.equal(buildMetricDisplayFields(rows).impactFactor, 'IF 6.1');
    assert.equal(comparableMetrics(rows).length, 1);
    assert.ok(comparableMetrics(rows).every((row) => row.metricYear !== null));
  });

  it('缺失值保持 null，不被写成 0', async () => {
    const service = localService(MISSING_VALUE_CSV);
    const rows = records(await service.lookupJournal(journalQuery(), [2023], testContext()));
    const jif = rows.find((row) => row.system === 'jif');
    assert.equal(jif?.value, null);
    assert.notEqual(jif?.value, 0);
    assert.equal(buildMetricDisplayFields(rows).impactFactor, '—');
    assert.equal(rows.find((row) => row.system === 'cas_major')?.quartile, '1区');
  });

  it('真实 0 保持 0，不被当成缺失', async () => {
    const table = parseMetricsTable(
      JSON.stringify([{ issn: TEST_ISSN, system: 'jif', metric_year: 2023, value: 0 }]),
    );
    const service = createMetricsService({ providers: [createLocalTableProvider({ table })] });
    const rows = records(await service.lookupJournal(journalQuery(), [2023], testContext()));
    assert.equal(rows[0]?.value, 0);
    assert.equal(buildMetricDisplayFields(rows).impactFactor, 'IF 0.0');
  });

  it('结果只含契约指标字段，不写 libraryCatalog/callNumber', async () => {
    const rows = records(await localService(SAMPLE_CSV).lookupJournal(journalQuery(), [2023], testContext()));
    assert.ok(rows.length > 0);
    for (const row of rows) {
      assert.equal('libraryCatalog' in row, false);
      assert.equal('callNumber' in row, false);
      assert.deepEqual(
        Object.keys(row).sort(),
        [
          'journal',
          'matchEvidence',
          'metricName',
          'metricYear',
          'provenance',
          'publishedVersion',
          'quartile',
          'subject',
          'system',
          'topJournal',
          'uncertain',
          'value',
        ].sort(),
      );
    }
  });
});

describe('指标服务：期刊匹配边界', () => {
  it('期刊更名：ISSN 命中时按 ISSN 认证，别名仅作辅助', async () => {
    const service = localService(RENAMED_CSV);
    const byIssn = await service.lookupJournal(journalQuery({ title: 'New Journal Name' }), [2023], testContext());
    assert.equal(byIssn.status, 'success');
    assert.equal(records(byIssn)[0]?.matchEvidence.matchedBy, 'issn');
    assert.equal(records(byIssn)[0]?.uncertain, false);

    const byAlias = await service.lookupJournal(
      journalQuery({ issn: null, issnL: null, title: 'New Journal Name' }),
      [2023],
      testContext(),
    );
    assert.equal(byAlias.status, 'success');
    assert.equal(records(byAlias)[0]?.matchEvidence.matchedBy, 'alias');
    assert.equal(records(byAlias)[0]?.uncertain, true);
  });

  it('同名但 ISSN 不同：拒绝，不产生指标', async () => {
    const service = localService(SAME_NAME_CSV);
    const result = await service.lookupJournal(
      journalQuery({ issn: '0036-8075', issnL: null, title: 'Nature' }),
      [2023],
      testContext(),
    );
    assert.equal(result.status, 'not_found');
    assert.equal(result.value, null);
    assert.match(result.note ?? '', /拒绝/);
  });

  it('同名多刊（无 ISSN）拒绝歧义匹配', async () => {
    const service = localService(AMBIGUOUS_TITLE_CSV);
    const result = await service.lookupJournal(
      journalQuery({ issn: null, issnL: null, title: 'Same Name' }),
      [2023],
      testContext(),
    );
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /同名误配/);
  });

  it('近似刊名不匹配', async () => {
    const service = localService(SAMPLE_CSV);
    const result = await service.lookupJournal(
      journalQuery({ issn: null, issnL: null, title: 'Example Journal of Testin', aliases: [] }),
      [2023],
      testContext(),
    );
    assert.equal(result.status, 'not_found');
    assert.equal(result.value, null);
  });

  it('缺少期刊身份时不发起查询', async () => {
    const service = localService(SAMPLE_CSV);
    const result = await service.lookupJournal(createJournalIdentity(), [], testContext());
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /缺少期刊身份/);
    assert.equal(result.attempts.length, 0);
  });
});

describe('指标服务：来源失败与取消', () => {
  it('没有来源时返回 not_found，不编造指标', async () => {
    const result = await createMetricsService({ providers: [] }).lookupJournal(
      journalQuery(),
      [2023],
      testContext(),
    );
    assert.equal(result.status, 'not_found');
    assert.equal(result.value, null);
    assert.match(result.note ?? '', /没有可用的指标来源/);
  });

  it('来源失败但本地表成功：partial 必带说明', async () => {
    const broken: MetricsProvider = {
      id: 'broken',
      label: '坏来源',
      kind: 'custom',
      availability: () => ({ available: true, reason: null }),
      lookup: async () => ({
        status: 'failed',
        drafts: [],
        error: createProviderError({ status: 500, message: 'HTTP 500', provider: 'broken' }),
        note: null,
      }),
    };
    const table = parseMetricsTable(SAMPLE_CSV);
    const service = createMetricsService({
      providers: [createLocalTableProvider({ table }), broken],
    });
    const result = await service.lookupJournal(journalQuery(), [2023], testContext());
    assert.equal(result.status, 'partial');
    assert.ok(result.note && result.note.includes('失败来源：broken'));
    assert.equal(result.attempts.filter((attempt) => attempt.status === 'failed').length, 1);
    assert.equal(records(result).length, 5);
  });

  it('来源抛异常被归类为失败而不是静默丢弃', async () => {
    const throwing: MetricsProvider = {
      id: 'throwing',
      label: '异常来源',
      kind: 'custom',
      availability: () => ({ available: true, reason: null }),
      lookup: async () => {
        throw new Error('boom');
      },
    };
    const result = await createMetricsService({ providers: [throwing] }).lookupJournal(
      journalQuery(),
      [2023],
      testContext(),
    );
    assert.equal(result.status, 'failed');
    assert.equal(result.attempts[0]?.status, 'failed');
    assert.equal(result.attempts[0]?.error?.provider, 'throwing');
  });

  it('已取消的任务立即返回 cancelled', async () => {
    const ctx = testContext();
    ctx.cancel();
    const result = await localService(SAMPLE_CSV).lookupJournal(journalQuery(), [2023], ctx);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.value, null);
  });
});

describe('指标服务：Top 三态', () => {
  it('无 Top 来源时未知', async () => {
    const rows = records(await localService(SAMPLE_CSV).lookupJournal(journalQuery(), [2023], testContext()));
    assert.ok(rows.every((row) => row.topJournal === null));
    assert.equal(buildMetricDisplayFields(rows).top, '?');
  });

  it('用户 Top 列表命中为是，移除项优先为否', async () => {
    const entry = createTopListEntry({ issn: TEST_ISSN });
    const topService = localService(SAMPLE_CSV, { userTop: [entry] });
    const rows = records(await topService.lookupJournal(journalQuery(), [2023], testContext()));
    assert.ok(rows.every((row) => row.topJournal === true));
    assert.equal(buildMetricDisplayFields(rows).top, '🔥');

    const removedService = localService(SAMPLE_CSV, { userTop: [entry], userRemoved: [entry] });
    const removed = records(await removedService.lookupJournal(journalQuery(), [2023], testContext()));
    assert.ok(removed.every((row) => row.topJournal === false));
    assert.equal(buildMetricDisplayFields(removed).top, '');
  });

  it('外部标记参与判定', async () => {
    const externalService = localService(SAMPLE_CSV, {
      externalTop: [createTopListEntry({ issn: TEST_ISSN })],
    });
    const rows = records(await externalService.lookupJournal(journalQuery(), [2023], testContext()));
    assert.ok(rows.every((row) => row.topJournal === true));
  });
});

describe('模块注册', () => {
  it('start 后容器中可取得 metrics 服务', async () => {
    const container = createServiceContainer();
    const module = createMetricsModule({ createService: () => createMetricsService({ providers: [] }) });
    await module.start({ services: container, logger: createNullLogger() });
    assert.equal(container.has('metrics'), true);
    assert.equal(typeof container.get('metrics').lookupJournal, 'function');
  });
});
