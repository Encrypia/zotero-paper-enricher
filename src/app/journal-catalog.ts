import type { JournalMetric } from '../contracts/metrics.js';
import type { StoredMetricSet } from '../contracts/storage.js';
import {
  DEFAULT_JOURNAL_MAX_AGE_DAYS,
  isJournalCacheFresh,
  latestFetchedAt,
  summarizeJournal,
  type JournalCatalogEntry,
} from '../ui/journal-catalog.js';

/**
 * 本地期刊信息目录的读路径。
 *
 * 数据直接复用 storage 已有的 `metrics` 记录（键为期刊键），只做聚合与新鲜度判断，
 * 不引入新的存储格式，也不修改公共契约；写入仍走 `storage.writeMetrics`。
 */
export interface JournalRecordSource {
  listRecords(kind?: 'metrics'): Promise<Array<{ key: string; payload: unknown }>>;
  getRecord(kind: 'metrics', key: string): Promise<{ key: string; payload: unknown } | null>;
}

export interface JournalCatalogOptions {
  backend: JournalRecordSource;
  /** 缓存有效期（天）；超过后下次补全会重新查询。缺省 180 天。 */
  maxAgeDays?: number;
  /** 注入"现在"，便于测试。 */
  now?: () => number;
}

function metricPayload(raw: unknown): StoredMetricSet | null {
  if (!raw || typeof raw !== 'object') return null;
  const payload = raw as Partial<StoredMetricSet>;
  if (!Array.isArray(payload.metrics)) return null;
  return payload as StoredMetricSet;
}

export interface JournalCatalog {
  /** 全部已收录期刊，按期刊名排序。 */
  list(): Promise<JournalCatalogEntry[]>;
  /** 该期刊的缓存指标；过期或没有则返回 null（调用方应重新查询）。 */
  freshMetrics(journalKey: string): Promise<JournalMetric[] | null>;
}

export function createJournalCatalog(options: JournalCatalogOptions): JournalCatalog {
  const maxAgeDays = options.maxAgeDays ?? DEFAULT_JOURNAL_MAX_AGE_DAYS;
  const now = options.now ?? (() => Date.now());

  return {
    async list() {
      const records = await options.backend.listRecords('metrics');
      const entries: JournalCatalogEntry[] = [];
      for (const record of records) {
        const payload = metricPayload(record.payload);
        if (!payload?.metrics.length) continue;
        entries.push(summarizeJournal(record.key, payload.metrics));
      }
      entries.sort((left, right) =>
        (left.title ?? left.journalKey).localeCompare(right.title ?? right.journalKey),
      );
      return entries;
    },

    async freshMetrics(journalKey) {
      const record = await options.backend.getRecord('metrics', journalKey);
      const payload = record ? metricPayload(record.payload) : null;
      if (!payload?.metrics.length) return null;
      const updatedAt = latestFetchedAt(payload.metrics);
      if (!isJournalCacheFresh(updatedAt, now(), maxAgeDays)) return null;
      return [...payload.metrics];
    },
  };
}
