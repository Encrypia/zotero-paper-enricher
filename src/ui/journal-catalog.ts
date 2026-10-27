import type { JournalMetric, MetricSystem } from '../contracts/metrics.js';
import type { JournalIdentity } from '../contracts/identity.js';
import { latestJournalMetrics } from '../contracts/journal-cache.js';

/**
 * 期刊信息目录的展示模型与纯逻辑。
 *
 * 同一期刊的所有文章共用一份指标（IF / 分区 / Top），没必要每篇都重新查。
 * 一刊一行，聚合各体系最新有效年度；不按更新时间使缓存失效。
 */
export interface JournalCatalogEntry {
  journalKey: string;
  title: string | null;
  aliases: string[];
  issn: string | null;
  issnL: string | null;
  /** 展示用分区：优先中科院大类，其次中科院小类，最后 JCR。 */
  quartile: string | null;
  quartileSystem: MetricSystem | null;
  impactFactor: number | null;
  impactFactorYear: number | null;
  top: boolean | null;
  subject: string | null;
  /** 最近一次抓取时间（ISO 8601）。 */
  updatedAt: string | null;
  metricCount: number;
  systemMetrics?: JournalMetric[];
}

function latestByYear(metrics: readonly JournalMetric[]): JournalMetric | null {
  return metrics.reduce((best, current) =>
    (current.metricYear ?? -Infinity) > (best.metricYear ?? -Infinity) ? current : best,
  );
}

export function pickQuartileMetric(metrics: readonly JournalMetric[]): JournalMetric | null {
  const order: MetricSystem[] = ['cas_major', 'cas_minor', 'jcr_quartile'];
  for (const system of order) {
    const found = metrics.filter((metric) => metric.system === system && metric.quartile);
    if (found.length) return latestByYear(found);
  }
  return null;
}

export function pickImpactFactorMetric(metrics: readonly JournalMetric[]): JournalMetric | null {
  const found = metrics.filter((metric) => metric.system === 'jif' && metric.value !== null);
  return found.length ? latestByYear(found) : null;
}

export function pickTopFlag(metrics: readonly JournalMetric[]): boolean | null {
  const found = metrics.find((metric) => metric.topJournal !== null);
  return found ? found.topJournal : null;
}

export function latestFetchedAt(metrics: readonly JournalMetric[]): string | null {
  let latest: string | null = null;
  for (const metric of metrics) {
    const at = metric.provenance?.fetchedAt ?? null;
    if (at && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/** 把一组指标聚合成列表里的一行。 */
export function summarizeJournal(journalKey: string, input: readonly JournalMetric[], identity?: JournalIdentity): JournalCatalogEntry {
  const metrics = latestJournalMetrics(input);
  const journal = identity ?? metrics[0]?.journal ?? null;
  const quartile = pickQuartileMetric(metrics);
  const impact = pickImpactFactorMetric(metrics);
  return {
    journalKey,
    title: journal?.title ?? null,
    aliases: journal?.aliases ? [...journal.aliases] : [],
    issn: journal?.issn ?? null,
    issnL: journal?.issnL ?? null,
    quartile: quartile?.quartile ?? null,
    quartileSystem: quartile?.system ?? null,
    impactFactor: impact?.value ?? null,
    impactFactorYear: impact?.metricYear ?? null,
    top: pickTopFlag(metrics),
    subject: quartile?.subject ?? null,
    updatedAt: latestFetchedAt(metrics),
    metricCount: metrics.length,
    systemMetrics: metrics,
  };
}
