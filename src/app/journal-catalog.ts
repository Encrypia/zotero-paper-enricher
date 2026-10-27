import type { JournalMetric } from '../contracts/metrics.js';
import type { JournalIdentity } from '../contracts/identity.js';
import type { StoredMetricSet } from '../contracts/storage.js';
import { journalMatchesKey, latestJournalMetrics, sameJournal } from '../contracts/journal-cache.js';
import { summarizeJournal, type JournalCatalogEntry } from '../ui/journal-catalog.js';

export interface JournalRecordSource {
  readonly metricsRevision?: number;
  listRecords(kind?: 'metrics'): Promise<Array<{ key: string; payload: unknown }>>;
  getRecord(kind: 'metrics', key: string): Promise<{ key: string; payload: unknown } | null>;
}
export interface JournalCatalogOptions {
  /** 兼容旧调用方；历史名称不再生成期刊列表行。 */
  knownJournals?: () => Promise<readonly string[]>;
  topJournals?: () => Promise<readonly string[]>;
  backend: JournalRecordSource;
}
export interface JournalCatalog {
  list(): Promise<JournalCatalogEntry[]>;
  read(journal: JournalIdentity | string): Promise<StoredMetricSet | null>;
  /** 兼容旧调用名称；缓存永久有效，只由用户主动更新。 */
  freshMetrics(journalKey: string): Promise<JournalMetric[] | null>;
}
export function createJournalCatalog(options: JournalCatalogOptions): JournalCatalog {
  type Row = StoredMetricSet & { journal: JournalIdentity };
  const name = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const tokens = (journal: JournalIdentity): string[] => [
    ...[journal.issn, journal.issnL].filter((value): value is string => Boolean(value)).map(value => value.replace(/[^0-9X]/gi, '').toUpperCase()).filter(value => /^\d{7}[\dX]$/.test(value)).map(value => `i:${value}`),
    ...[journal.title, ...journal.aliases].filter((value): value is string => Boolean(value?.trim())).map(value => `n:${name(value)}`),
  ];
  let snapshot: { revision: number; rows: Row[] } | undefined;
  let pending: { revision: number | undefined; promise: Promise<Row[]> } | undefined;
  const records = async (): Promise<Row[]> => {
    const revision = options.backend.metricsRevision;
    if (revision !== undefined && snapshot?.revision === revision) return snapshot.rows;
    if (pending && pending.revision === revision) return pending.promise;
    const promise = options.backend.listRecords('metrics').then(values => values.flatMap(record => {
    const value = record.payload as StoredMetricSet | null;
    if (!value || !Array.isArray(value.metrics)) return [];
    const journal = value.journal ?? value.metrics[0]?.journal;
    return journal ? [{ ...value, journalKey: record.key, journal, metrics: latestJournalMetrics(value.metrics) }] : [];
    }));
    const loading = { revision, promise };
    pending = loading;
    try {
      const rows = await promise;
      if (revision !== undefined && options.backend.metricsRevision === revision) snapshot = { revision, rows };
      return rows;
    } finally { if (pending === loading) pending = undefined; }
  };
  let indexedRows: Row[] | undefined;
  let index = new Map<string, Set<Row>>();
  const read = async (journal: JournalIdentity | string): Promise<StoredMetricSet | null> => {
    const rows = await records();
    if (indexedRows !== rows) {
      index = new Map();
      for (const row of rows) for (const token of [`k:${row.journalKey}`, ...tokens(row.journal)]) {
        const matches = index.get(token) ?? new Set<Row>(); matches.add(row); index.set(token, matches);
      }
      indexedRows = rows;
    }
    const keys = typeof journal === 'string' ? [`k:${journal}`, `n:${name(journal)}`, ...(/^[\dXx-]+$/.test(journal) ? [`i:${journal.replace(/[^0-9X]/gi, '').toUpperCase()}`] : [])] : tokens(journal);
    const candidates = [...new Set(keys.flatMap(key => [...(index.get(key) ?? [])]))].filter(value => typeof journal === 'string'
      ? value.journalKey === journal || journalMatchesKey(value.journal, journal)
      : sameJournal(value.journal, journal));
    if (!candidates.length) return null;
    if (candidates.some(left => candidates.some(right => !sameJournal(left.journal, right.journal)))) return null;
    return JSON.parse(JSON.stringify({ ...candidates[0]!, metrics: latestJournalMetrics(candidates.flatMap(value => value.metrics)) })) as StoredMetricSet;
  };
  return {
    read,
    async freshMetrics(key) { return (await read(key))?.metrics ?? null; },
    async list() {
      const entries: JournalCatalogEntry[] = [];
      const entryIndex = new Map<string, Set<number>>();
      const addIndex = (entry: JournalCatalogEntry, position: number) => {
        for (const token of tokens(entry)) {
          const positions = entryIndex.get(token) ?? new Set<number>(); positions.add(position); entryIndex.set(token, positions);
        }
      };
      for (const record of await records()) {
        const possible = [...new Set(tokens(record.journal).flatMap(token => [...(entryIndex.get(token) ?? [])]))].sort((a, b) => a - b);
        const index = possible.find(position => sameJournal(record.journal, entries[position]!)) ?? -1;
        if (index < 0) { entries.push(summarizeJournal(record.journalKey, record.metrics, record.journal)); addIndex(entries.at(-1)!, entries.length - 1); }
        else {
          const old = entries[index]!;
          entries[index] = summarizeJournal(old.journalKey, latestJournalMetrics([...(old.systemMetrics ?? []), ...record.metrics]), record.journal);
          addIndex(entries[index]!, index);
        }
      }
      const topTitles = await options.topJournals?.() ?? [];
      const tops = new Set(topTitles.map(title => title.trim().toLowerCase()));
      // 名单只为已有记录提供资格，不能重建用户已经删除的期刊条目。
      for (const entry of entries) if ([entry.title, ...entry.aliases].some(title => title && tops.has(title.trim().toLowerCase()))) entry.top = true;
      return JSON.parse(JSON.stringify(entries.sort((left, right) => (left.title ?? left.journalKey).localeCompare(right.title ?? right.journalKey)))) as JournalCatalogEntry[];
    },
  };
}
