import type { JournalIdentity } from './identity.js';
import type { Provenance } from './provenance.js';
import type { ProviderResult } from './results.js';

/**
 * 指标体系。不同体系与不同年份的记录不得合并成同一个“Q1”标签。
 */
export type MetricSystem = 'jif' | 'jcr_quartile' | 'cas_major' | 'cas_minor' | 'other';

export const METRIC_SYSTEM_LABELS: Readonly<Record<MetricSystem, string>> = {
  jif: 'JIF',
  jcr_quartile: 'JCR 分区',
  cas_major: '中科院大类',
  cas_minor: '中科院小类',
  other: '其他体系',
};

export interface MetricMatchEvidence {
  /** 期刊匹配依据：ISSN 优先，题名与别名为辅助。 */
  matchedBy: 'issn' | 'issn_l' | 'title' | 'alias';
  confidence: number;
  /** 实际用于匹配的值，便于复核。 */
  matchedValue: string | null;
}

export interface JournalMetric {
  journal: JournalIdentity;
  system: MetricSystem;
  /** 指标名称，例如 'JIF'、'CAS 大类分区'。 */
  metricName: string;
  /** 指标年份；未知为 null，禁止用抓取年份冒充。 */
  metricYear: number | null;
  /** 发布版本，例如 'JCR 2023'。 */
  publishedVersion: string | null;
  /** 学科分类；未知为 null。 */
  subject: string | null;
  /** 数值缺失为 null，真实 0 写 0。 */
  value: number | null;
  /** 分区标签，例如 'Q1'；非分区体系为 null。 */
  quartile: string | null;
  provenance: Provenance;
  matchEvidence: MetricMatchEvidence;
  /** 匹配依据不足或仅名称匹配时为 true，UI 必须区别展示。 */
  uncertain: boolean;
}

export type JournalMetricResult = ProviderResult<JournalMetric[]>;

/** 指标标签始终带体系与年份，避免把不同体系合并成同一个 Q1。 */
export function formatMetricLabel(metric: JournalMetric): string {
  const system = METRIC_SYSTEM_LABELS[metric.system];
  const year = metric.metricYear === null ? '年份未知' : String(metric.metricYear);
  const subject = metric.subject ? ` ${metric.subject}` : '';
  const value = metric.quartile ?? (metric.value === null ? '数值未知' : String(metric.value));
  return `${system}${subject} ${value}（${year}）`;
}

/** 缺失值不得显示为 0；真实 0 必须显示为 0。 */
export function formatMetricValue(value: number | null): string {
  return value === null ? '未知' : String(value);
}
