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
  /**
   * 是否 Top 期刊（资格字段）。true=是，false=否，null=未知。
   * 判定值 = (外部标记 ∪ 用户列表) − 用户移除，由 06 计算。
   */
  topJournal: boolean | null;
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

/**
 * 分区显示模板。
 *
 * 用户可基于默认模板修改；占位符只允许下列六项（`{jif}` 不是分区模板的一部分，
 * IF 是独立字段）。空槽显示 `—`；全部无数据时按模板输出 `—，—，—`，
 * 由调用方决定"未查询"时整段不渲染。
 */
export const METRIC_TEMPLATE_PLACEHOLDERS = [
  '{cas_major}',
  '{cas_minor}',
  '{cas_minor_subject}',
  '{jcr_quartile}',
  '{metric_year}',
  '{source}',
] as const;

export const DEFAULT_METRIC_TEMPLATE = '{cas_major}，{cas_minor}，JCR {jcr_quartile}';

export const EMPTY_SLOT = '—';

export interface MetricDisplayTemplate {
  template: string;
  /** 空槽符号，默认 `—`。 */
  emptySlot: string;
}

export function createMetricDisplayTemplate(template: string = DEFAULT_METRIC_TEMPLATE): MetricDisplayTemplate {
  return { template, emptySlot: EMPTY_SLOT };
}

/** 模板校验：返回问题清单，空数组表示通过。 */
export function validateMetricTemplate(template: string): string[] {
  if (!template.trim()) return ['模板不能为空'];
  const used = template.match(/\{[a-z_]+\}/gi) ?? [];
  const issues: string[] = [];
  for (const token of used) {
    if (!(METRIC_TEMPLATE_PLACEHOLDERS as readonly string[]).includes(token.toLowerCase())) {
      issues.push(`未知占位符 ${token}`);
    }
  }
  if (!used.length) issues.push('模板至少要包含一个占位符');
  return issues;
}

/** 同一体系多年份取最新（Y1）；年份未知的排在最后。 */
function latestBySystem(metrics: readonly JournalMetric[], system: MetricSystem): JournalMetric | null {
  const candidates = metrics.filter((metric) => metric.system === system);
  if (!candidates.length) return null;
  return candidates.reduce((best, current) => {
    const bestYear = best.metricYear ?? Number.NEGATIVE_INFINITY;
    const currentYear = current.metricYear ?? Number.NEGATIVE_INFINITY;
    return currentYear > bestYear ? current : best;
  });
}

function slotValue(metric: JournalMetric | null): string {
  if (!metric) return EMPTY_SLOT;
  return metric.quartile ?? (metric.value === null ? EMPTY_SLOT : String(metric.value));
}

export interface RenderMetricOptions {
  emptySlot?: string;
  /** 仅当取值来源不是首选来源时传入来源名，否则为 null。 */
  sourceLabel?: string | null;
}

/**
 * 渲染分区显示。
 *
 * 调用方负责："未查询"时整段不渲染。
 * 已查询但所有体系都没有数据时，按用户约定输出 `—，—，—`（不保留模板里的固定文字，
 * 否则会出现 `—，—，JCR —` 这类看起来像有数据的输出）。
 */
export function renderMetricDisplay(
  metrics: readonly JournalMetric[],
  template: string = DEFAULT_METRIC_TEMPLATE,
  options: RenderMetricOptions = {},
): string {
  const empty = options.emptySlot ?? EMPTY_SLOT;
  const major = latestBySystem(metrics, 'cas_major');
  const minor = latestBySystem(metrics, 'cas_minor');
  const jcr = latestBySystem(metrics, 'jcr_quartile');
  const tokens = template.match(/\{[a-z_]+\}/gi) ?? [];
  const values: Record<string, string> = {
    '{cas_major}': slotValue(major),
    '{cas_minor}': slotValue(minor),
    '{cas_minor_subject}': minor?.subject ?? empty,
    '{jcr_quartile}': jcr?.quartile ?? empty,
    '{metric_year}': String(jcr?.metricYear ?? minor?.metricYear ?? major?.metricYear ?? empty),
    '{source}': options.sourceLabel ?? '',
  };
  const dataTokens = tokens.filter((token) => token.toLowerCase() !== '{source}');
  const hasAnyValue = dataTokens.some((token) => values[token.toLowerCase()] !== empty);
  if (tokens.length && !hasAnyValue) {
    return dataTokens.map(() => empty).join('，');
  }
  return template.replace(/\{[a-z_]+\}/gi, (token) => values[token.toLowerCase()] ?? empty).trim();
}

/** IF 独立字段：1 位小数，或空槽。 */
export function renderImpactFactor(metric: JournalMetric | null, emptySlot = EMPTY_SLOT): string {
  if (!metric || metric.value === null) return emptySlot;
  return `IF ${metric.value.toFixed(1)}`;
}

export type TopState = 'yes' | 'no' | 'unknown';

/** top 是资格字段：🔥=是 / 空=否 / ?=未查询或数据缺失。 */
export function topState(metric: JournalMetric | null): TopState {
  if (!metric || metric.topJournal === null || metric.topJournal === undefined) return 'unknown';
  return metric.topJournal ? 'yes' : 'no';
}

export function renderTopBadge(state: TopState): string {
  if (state === 'yes') return '🔥';
  if (state === 'unknown') return '?';
  return '';
}
