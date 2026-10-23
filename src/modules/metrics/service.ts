import { toProviderError } from '../../contracts/errors.js';
import type { JournalIdentity } from '../../contracts/identity.js';
import type { JournalMetric, JournalMetricResult, MetricSystem } from '../../contracts/metrics.js';
import { createProvenance } from '../../contracts/provenance.js';
import {
  cancelled,
  failed,
  notFound,
  partial,
  succeeded,
  type ProviderAttempt,
} from '../../contracts/results.js';
import type { MetricsService } from '../../contracts/services.js';
import type { JobContext } from '../../contracts/jobs.js';
import { createTopResolver, type TopResolution, type TopResolver, type TopResolverConfig } from './top.js';
import type { MetricDraft, MetricsLookupRequest, MetricsProvider, ProviderLookupOutcome } from './types.js';

/**
 * 指标服务：按来源顺序查询，合并为多条独立记录。
 *
 * 合并规则：
 * - 同刊同年不同体系/学科是不同记录，绝不合并成“综合 Q1”；
 * - 同维度重复记录保留先出现的来源，并计入 partial 说明；
 * - 缺年份记录可入库，但标记 uncertain，且不参与分区比较；
 * - 来源失败或不可用只影响 status/note，不会凭空产生指标。
 */
export interface MetricsServiceOptions {
  providers: readonly MetricsProvider[];
  /** 直接传 resolver，或传列表配置（内部创建 resolver）。 */
  top?: TopResolver | TopResolverConfig;
  /** 结果 provenance 的来源名，默认 'metrics'。 */
  aggregatorId?: string;
}

const SYSTEM_ORDER: Readonly<Record<MetricSystem, number>> = {
  jif: 0,
  jcr_quartile: 1,
  cas_major: 2,
  cas_minor: 3,
  other: 4,
};

function isTopResolver(value: TopResolver | TopResolverConfig | undefined): value is TopResolver {
  return value !== undefined && typeof (value as TopResolver).resolve === 'function';
}

function outcomeToStatus(status: ProviderLookupOutcome['status']): ProviderAttempt['status'] {
  switch (status) {
    case 'ok':
      return 'success';
    case 'empty':
      return 'not_found';
    case 'skipped':
      return 'not_requested';
    case 'failed':
      return 'failed';
  }
}

function dimensionKey(draft: MetricDraft): string {
  return [
    draft.system,
    draft.metricYear === null ? 'unknown' : String(draft.metricYear),
    draft.subject ?? '',
    draft.publishedVersion ?? '',
    draft.metricName,
  ].join('|');
}

function compareMetrics(left: JournalMetric, right: JournalMetric): number {
  const systemDiff = SYSTEM_ORDER[left.system] - SYSTEM_ORDER[right.system];
  if (systemDiff !== 0) return systemDiff;
  const leftYear = left.metricYear ?? Number.NEGATIVE_INFINITY;
  const rightYear = right.metricYear ?? Number.NEGATIVE_INFINITY;
  if (leftYear !== rightYear) return rightYear - leftYear;
  const leftSubject = left.subject ?? '';
  const rightSubject = right.subject ?? '';
  if (leftSubject !== rightSubject) return leftSubject < rightSubject ? -1 : 1;
  return left.metricName < right.metricName ? -1 : left.metricName > right.metricName ? 1 : 0;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim()))];
}

export function createMetricsService(options: MetricsServiceOptions): MetricsService {
  const providers = options.providers ?? [];
  const resolver = isTopResolver(options.top) ? options.top : createTopResolver(options.top ?? {});
  const aggregatorId = options.aggregatorId ?? 'metrics';

  return {
    async lookupJournal(journal: JournalIdentity, years: number[], ctx: JobContext): Promise<JournalMetricResult> {
      const attempts: ProviderAttempt[] = [];
      if (ctx.signal.aborted) return cancelled<JournalMetric[]>(attempts);
      if (!journal.issn && !journal.issnL && !journal.title) {
        return notFound<JournalMetric[]>([], '缺少期刊身份（ISSN / ISSN-L / 刊名），无法查询');
      }

      const requestedYears = years.filter((year) => Number.isInteger(year));
      const request: MetricsLookupRequest = { journal, years: requestedYears, ctx };
      const top: TopResolution = resolver.resolve(journal);

      const notes: string[] = [];
      const drafts: MetricDraft[] = [];
      const failedProviders: string[] = [];
      const skippedProviders: string[] = [];
      let okCount = 0;

      for (const provider of providers) {
        if (ctx.signal.aborted) return cancelled<JournalMetric[]>(attempts);
        const availability = provider.availability(request);
        if (!availability.available) {
          skippedProviders.push(provider.id);
          attempts.push({ provider: provider.id, status: 'not_requested', error: null, durationMs: null });
          if (availability.reason) notes.push(`${provider.id}：${availability.reason}`);
          continue;
        }

        const started = Date.now();
        let outcome: ProviderLookupOutcome;
        try {
          outcome = await provider.lookup(request);
        } catch (error) {
          outcome = { status: 'failed', drafts: [], error: toProviderError(error, provider.id), note: null };
        }
        const durationMs = Math.max(0, Date.now() - started);
        if (outcome.status === 'ok') {
          okCount += 1;
          drafts.push(...outcome.drafts);
        } else if (outcome.status === 'failed') {
          failedProviders.push(provider.id);
        } else if (outcome.status === 'skipped') {
          skippedProviders.push(provider.id);
        }
        attempts.push({
          provider: provider.id,
          status: outcomeToStatus(outcome.status),
          error: outcome.error,
          durationMs,
        });
        if (outcome.note) notes.push(`${provider.id}：${outcome.note}`);
      }

      if (ctx.signal.aborted) return cancelled<JournalMetric[]>(attempts);

      if (!okCount) {
        const firstError = attempts.find((attempt) => attempt.status === 'failed' && attempt.error !== null)?.error ?? null;
        if (firstError) return failed<JournalMetric[]>(firstError, attempts);
        return notFound<JournalMetric[]>(
          attempts,
          unique(notes).join('；') || '没有可用的指标来源，未产生任何指标',
        );
      }

      const inYears = drafts.filter(
        (draft) =>
          draft.metricYear === null || !requestedYears.length || requestedYears.includes(draft.metricYear),
      );
      const droppedByYear = drafts.length - inYears.length;

      if (!inYears.length) {
        return notFound<JournalMetric[]>(
          attempts,
          unique(notes).join('；') || '来源没有该期刊在请求年份内的指标记录',
        );
      }

      const seen = new Map<string, MetricDraft>();
      let duplicates = 0;
      for (const draft of inYears) {
        const key = dimensionKey(draft);
        if (seen.has(key)) {
          duplicates += 1;
          continue;
        }
        seen.set(key, draft);
      }

      const records: JournalMetric[] = [...seen.values()].map((draft) => ({
        journal: draft.journal,
        system: draft.system,
        metricName: draft.metricName,
        metricYear: draft.metricYear,
        publishedVersion: draft.publishedVersion,
        subject: draft.subject,
        value: draft.value,
        quartile: draft.quartile,
        topJournal: top.value,
        provenance: draft.provenance,
        matchEvidence: draft.matchEvidence,
        uncertain: draft.uncertain || draft.metricYear === null,
      }));
      records.sort(compareMetrics);

      const provenance = createProvenance({
        provider: aggregatorId,
        sourceUrl: null,
        fetchedAt: ctx.now(),
        method: 'aggregate',
        note: null,
      });

      const unknownYear = records.filter((record) => record.metricYear === null).length;
      const reasons = [...notes];
      if (failedProviders.length) reasons.push(`失败来源：${failedProviders.join('、')}`);
      if (skippedProviders.length) reasons.push(`跳过来源：${skippedProviders.join('、')}`);
      if (duplicates) reasons.push(`合并时忽略 ${duplicates} 条同维度重复记录`);
      if (droppedByYear) reasons.push(`${droppedByYear} 条记录不在请求年份内`);
      if (unknownYear) reasons.push(`${unknownYear} 条记录年份未知，不参与分区比较`);

      const partialReason = unique(reasons).join('；');
      if (partialReason) {
        return partial<JournalMetric[]>(records, provenance, partialReason, attempts);
      }
      return succeeded<JournalMetric[]>(records, provenance, attempts);
    },
  };
}
