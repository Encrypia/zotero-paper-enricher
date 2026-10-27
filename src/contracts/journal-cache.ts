import type { JournalIdentity } from './identity.js';
import type { JournalMetric, MetricSystem } from './metrics.js';

export const JOURNAL_SYSTEMS: readonly MetricSystem[] = ['jif', 'jcr_quartile', 'cas_major', 'cas_minor'];
const group = (metric: JournalMetric) => metric.system === 'other' ? `other:${metric.metricName}` : metric.system;
const dimension = (metric: JournalMetric) => JSON.stringify([group(metric), metric.subject]);
const knownLabel = (value: string | null) => Boolean(value?.trim() && !/^(无|未知|unknown|n\/a|[-—]+)$/i.test(value.trim()));
const usable = (metric: JournalMetric) => metric.system === 'jif' ? metric.value !== null : metric.system === 'other' ? metric.value !== null || knownLabel(metric.quartile) || metric.topJournal !== null : knownLabel(metric.quartile);

/** 一刊一组；每个体系只保留最新已知年度，保留该年度的各学科。 */
export function latestJournalMetrics(metrics: readonly JournalMetric[]): JournalMetric[] {
  const validGroups = new Set(metrics.filter(usable).map(group));
  metrics = metrics.filter(metric => !validGroups.has(group(metric)) || usable(metric));
  const years = new Map<string, number>();
  for (const metric of metrics) years.set(group(metric), Math.max(years.get(group(metric)) ?? -Infinity, metric.metricYear ?? -Infinity));
  const kept = new Map<string, JournalMetric>();
  for (const metric of metrics) {
    if ((metric.metricYear ?? -Infinity) !== years.get(group(metric))) continue;
    const key = dimension(metric);
    const before = kept.get(key);
    if (!before || metric.provenance.fetchedAt > before.provenance.fetchedAt) kept.set(key, metric);
  }
  return [...kept.values()];
}

export function mergeJournalMetrics(before: readonly JournalMetric[], incoming: readonly JournalMetric[], refresh = false): JournalMetric[] {
  const values = [...before];
  for (const metric of incoming) {
    const index = values.findIndex(value => dimension(value) === dimension(metric) && value.metricYear === metric.metricYear);
    if (index < 0) values.push(metric);
    else {
      const old = values[index]!;
      const filled = old.value === null && metric.value !== null || !knownLabel(old.quartile) && knownLabel(metric.quartile) || old.topJournal === null && metric.topJournal !== null;
      if (refresh && !usable(metric) && usable(old)) continue;
      values[index] = refresh ? metric : { ...(filled ? metric : old), value: old.value ?? metric.value, quartile: knownLabel(old.quartile) ? old.quartile : metric.quartile, topJournal: old.topJournal ?? metric.topJournal };
    }
  }
  return latestJournalMetrics(values);
}

export function missingJournalSystems(metrics: readonly JournalMetric[], wanted: readonly MetricSystem[] = JOURNAL_SYSTEMS): MetricSystem[] {
  const latest = latestJournalMetrics(metrics);
  return wanted.filter(system => !latest.some(metric => metric.system === system && (system === 'jif' ? metric.value !== null : Boolean(metric.quartile?.trim() && !/^(无|未知|unknown|n\/a|[-—]+)$/i.test(metric.quartile.trim())))));
}

const issns = (journal: JournalIdentity) => [journal.issn, journal.issnL].filter((value): value is string => Boolean(value)).map(value => value.replace(/[^0-9X]/gi, '').toUpperCase()).filter(value => /^\d{7}[\dX]$/.test(value));
const names = (journal: JournalIdentity) => [journal.title, ...journal.aliases].filter((value): value is string => Boolean(value?.trim())).map(value => value!.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase());

/** 有两个冲突 ISSN 时不能仅凭同名合并。 */
export function sameJournal(left: JournalIdentity, right: JournalIdentity): boolean {
  const a = issns(left), b = issns(right);
  if (a.length && b.length) return a.some(value => b.includes(value));
  const titles = names(right);
  return names(left).some(value => titles.includes(value));
}

export function journalMatchesKey(journal: JournalIdentity, key: string): boolean {
  return issns(journal).includes(key.replace(/[^0-9X]/gi, '').toUpperCase()) && /^[\dXx-]+$/.test(key)
    || names(journal).includes(key.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase());
}
