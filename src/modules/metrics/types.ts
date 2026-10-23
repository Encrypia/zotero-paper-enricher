import type { JobContext } from '../../contracts/jobs.js';
import type { JournalIdentity } from '../../contracts/identity.js';
import type { MetricMatchEvidence, MetricSystem } from '../../contracts/metrics.js';
import type { ProviderError } from '../../contracts/errors.js';
import type { Provenance } from '../../contracts/provenance.js';
import type { ProviderKind } from '../../contracts/settings.js';

/**
 * 指标来源的内部契约。
 *
 * 来源只产出“草稿”：topJournal 由服务统一判定，避免每个来源各写一套 Top 规则；
 * uncertain 也必须由来源显式给出，服务不能猜。
 */
export interface MetricDraft {
  journal: JournalIdentity;
  system: MetricSystem;
  metricName: string;
  metricYear: number | null;
  publishedVersion: string | null;
  subject: string | null;
  value: number | null;
  quartile: string | null;
  provenance: Provenance;
  matchEvidence: MetricMatchEvidence;
  uncertain: boolean;
}

export interface MetricsLookupRequest {
  journal: JournalIdentity;
  /** 请求的年份；空数组表示不限年份。 */
  years: number[];
  ctx: JobContext;
}

export type ProviderOutcomeStatus = 'ok' | 'empty' | 'skipped' | 'failed';

export interface ProviderLookupOutcome {
  status: ProviderOutcomeStatus;
  drafts: MetricDraft[];
  error: ProviderError | null;
  note: string | null;
}

export interface ProviderAvailability {
  available: boolean;
  /** 不可用原因，会进入结果说明；不得包含密钥。 */
  reason: string | null;
}

export interface MetricsProvider {
  id: string;
  label: string;
  kind: ProviderKind;
  availability(request: MetricsLookupRequest): ProviderAvailability;
  lookup(request: MetricsLookupRequest): Promise<ProviderLookupOutcome>;
}
