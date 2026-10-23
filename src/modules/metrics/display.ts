import {
  DEFAULT_METRIC_TEMPLATE,
  EMPTY_SLOT,
  renderImpactFactor,
  renderMetricDisplay,
  renderTopBadge,
  topState,
  type JournalMetric,
  type MetricSystem,
  type TopState,
} from '../../contracts/metrics.js';

/**
 * 三个显示字段互相独立，渲染统一复用契约函数：
 * - top（资格字段）：🔥 / 空 / ?；
 * - partition（分区）：`renderMetricDisplay()` + 模板，空槽 `—`；
 * - if（影响因子）：`renderImpactFactor()`，1 位小数。
 *
 * 本文件只做“选哪条记录”和字段拼装，不重新实现任何渲染规则。
 */
export interface MetricDisplayFields {
  top: string;
  partition: string;
  impactFactor: string;
  topState: TopState;
}

export interface MetricDisplayOptions {
  template?: string;
  emptySlot?: string;
  sourceLabel?: string | null;
}

function latestOfSystem(metrics: readonly JournalMetric[], system: MetricSystem): JournalMetric | null {
  let best: JournalMetric | null = null;
  for (const metric of metrics) {
    if (metric.system !== system) continue;
    if (metric.metricYear === null) {
      best ??= metric;
      continue;
    }
    if (best === null || best.metricYear === null || metric.metricYear > best.metricYear) best = metric;
  }
  return best;
}

/** 同一期刊的指标共享 Top 判定；没有任何判定值时是未知。 */
export function resolveTopState(metrics: readonly JournalMetric[]): TopState {
  for (const metric of metrics) {
    if (metric.topJournal === null || metric.topJournal === undefined) continue;
    return topState(metric);
  }
  return 'unknown';
}

export function buildMetricDisplayFields(
  metrics: readonly JournalMetric[],
  options: MetricDisplayOptions = {},
): MetricDisplayFields {
  const state = resolveTopState(metrics);
  return {
    top: renderTopBadge(state),
    partition: renderMetricDisplay(metrics, options.template ?? DEFAULT_METRIC_TEMPLATE, {
      emptySlot: options.emptySlot,
      sourceLabel: options.sourceLabel ?? null,
    }),
    impactFactor: renderImpactFactor(latestOfSystem(metrics, 'jif'), options.emptySlot ?? EMPTY_SLOT),
    topState: state,
  };
}

/**
 * 参与分区/排序比较的记录：年份未知的不参与。
 * 渲染层另有自己的最新年份规则，这里供推荐排序或自定义比较使用。
 */
export function comparableMetrics(metrics: readonly JournalMetric[]): JournalMetric[] {
  return metrics.filter((metric) => metric.metricYear !== null);
}
