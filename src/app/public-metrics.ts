import type { MetricSystem } from '../contracts/metrics.js';
import { createProvenance } from '../contracts/provenance.js';
import type { MetricsProvider, MetricDraft } from '../modules/metrics/index.js';
import { normalizeJournalTitle } from '../modules/metrics/index.js';
import { loadPublicMetricsData } from './public-metrics-data.js';

type Division = [Extract<MetricSystem, 'jcr_quartile' | 'cas_major' | 'cas_minor'>, string, string];
type Row = [string, string[], number | null, Division[]];
export interface PublicMetricsData {
  retrievedOn: string;
  datasets: Array<{ id: string; year: number; url: string; sha256: string; rows: Row[] }>;
}
export const PUBLIC_METRICS_ID = 'public_annual_snapshot';

/** Indexed once, queried locally; identifiers are checksum-validated at generation time. */
export function createPublicMetricsProvider(load: () => PublicMetricsData = loadPublicMetricsData): MetricsProvider {
  let data: PublicMetricsData | null = null;
  let indexes: Array<{ ids: Map<string, Set<Row>>; titles: Map<string, Set<Row>> }> = [];
  const add = (map: Map<string, Set<Row>>, key: string, row: Row) => {
    const set = map.get(key) ?? new Set<Row>(); set.add(row); map.set(key, set);
  };
  return {
    id: PUBLIC_METRICS_ID, label: '内置年度指标（公开转载）', kind: 'builtin',
    availability: () => ({ available: true, reason: null }),
    async lookup(request) {
      if (request.ctx.signal.aborted) return { status: 'skipped', drafts: [], error: null, note: '已取消' };
      if (!data) {
        data = load();
        indexes = data.datasets.map(dataset => {
          const ids = new Map<string, Set<Row>>(), titles = new Map<string, Set<Row>>();
          for (const row of dataset.rows) {
            for (const id of row[1]) add(ids, id, row);
            const title = normalizeJournalTitle(row[0]); if (title) add(titles, title, row);
          }
          return { ids, titles };
        });
      }
      const queryIds = [...new Set([request.journal.issn, request.journal.issnL].flatMap(value => (value ?? '').toUpperCase().match(/\d{4}-?\d{3}[\dX]/g) ?? []).map(id => id.replace(/^(\d{4})(\d{3}[\dX])$/, '$1-$2')))];
      const drafts: MetricDraft[] = [];
      for (const [i, dataset] of data.datasets.entries()) {
        if (request.years.length && !request.years.includes(dataset.year)) continue;
        const index = indexes[i]!;
        const candidates = new Set<Row>(); let matchedValue: string | null = null;
        if (queryIds.length) {
          for (const id of queryIds) for (const row of index.ids.get(id) ?? []) { candidates.add(row); matchedValue = id; }
        } else {
          for (const title of [request.journal.title, ...request.journal.aliases]) {
            const normalized = normalizeJournalTitle(title);
            if (normalized) for (const row of index.titles.get(normalized) ?? []) { candidates.add(row); matchedValue = title; }
          }
        }
        // Reject same-name or cross-identifier ambiguity rather than choosing a journal.
        if (candidates.size !== 1) continue;
        const row = [...candidates][0]!;
        const base = {
          journal: { title: row[0], issn: row[1][0] ?? null, issnL: null, aliases: [] },
          metricYear: dataset.year,
          publishedVersion: dataset.id === 'jcr' ? 'JCR 2025 数据年（2026 发布，公开转载快照）' : '中科院 2025 升级版（公开转载快照）',
          provenance: createProvenance({ provider: PUBLIC_METRICS_ID, sourceUrl: dataset.url, fetchedAt: `${data.retrievedOn}T00:00:00+08:00`, method: 'bundled_annual_snapshot', note: `公开转载，未逐刊对官方最终库核验；SHA256=${dataset.sha256}` }),
          matchEvidence: { matchedBy: queryIds.length ? 'issn' as const : 'title' as const, confidence: queryIds.length ? 0.95 : 0.7, matchedValue },
          uncertain: !queryIds.length,
        };
        if (row[2] !== null) drafts.push({ ...base, system: 'jif', metricName: 'JIF', subject: null, value: row[2], quartile: null });
        for (const [system, subject, quartile] of row[3]) drafts.push({ ...base, system, metricName: system === 'jcr_quartile' ? 'JCR 分区' : system === 'cas_major' ? 'CAS 大类分区' : 'CAS 小类分区', subject, value: null, quartile });
      }
      return { status: drafts.length ? 'ok' : 'empty', drafts, error: null, note: drafts.length ? '来自内置 2025 年度公开转载表；不是官方实时接口' : '内置年度表无可安全匹配的数据，可配置其他来源继续补充' };
    },
  };
}
