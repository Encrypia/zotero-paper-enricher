import type { StorageBackend } from '../modules/storage/backend.js';
import type { StoredMetricSet } from '../contracts/storage.js';
import { sameJournal } from '../contracts/journal-cache.js';

/**
 * 「期刊信息」窗口的删除能力。
 *
 * 只删插件自己的期刊记录（`store` 里的 `metrics` 记录），不改条目字段、不清理别名表；
 * 删除后条目列里的 Top/分区/IF 会回到「未查询」，需要时重新跑一次期刊查询。
 * 记录删除会让后端的 `metricsRevision` 递增，期刊目录的缓存快照因此自动失效。
 */
export interface JournalMaintenance {
  /** 删除单个期刊的本地记录；记录不存在时返回 false。 */
  remove(journalKey: string): Promise<boolean>;
  /**
   * 清除全部期刊记录，返回删除条数。
   *
   * 走后端的批量删除（一次落盘）；后端没有批量能力时才逐条删，并回报进度。
   */
  clear(onProgress?: (done: number, total: number) => void): Promise<number>;
}

export interface JournalMaintenanceOptions {
  backend: Pick<StorageBackend, 'deleteRecord' | 'listRecords' | 'deleteRecords'>;
  /** 有变化时通知装配层刷新条目列等缓存。 */
  onChanged?: () => void;
}

export function createJournalMaintenance(options: JournalMaintenanceOptions): JournalMaintenance {
  return {
    async remove(journalKey) {
      const records = await options.backend.listRecords('metrics');
      const target = records.find(record => record.key === journalKey)?.payload as StoredMetricSet | undefined;
      const journal = target?.journal ?? target?.metrics?.[0]?.journal;
      const keys = records.filter(record => {
        if (record.key === journalKey) return true;
        const value = record.payload as StoredMetricSet | undefined;
        const identity = value?.journal ?? value?.metrics?.[0]?.journal;
        return journal && identity && sameJournal(journal, identity);
      }).map(record => record.key);
      let deleted = false;
      if (options.backend.deleteRecords) deleted = (await options.backend.deleteRecords('metrics', keys)) > 0;
      else for (const key of keys) if (await options.backend.deleteRecord('metrics', key)) deleted = true;
      if (deleted) options.onChanged?.();
      return deleted;
    },
    async clear(onProgress) {
      const keys = (await options.backend.listRecords('metrics')).map((record) => record.key);
      if (!keys.length) return 0;
      onProgress?.(0, keys.length);
      let removed = 0;
      if (options.backend.deleteRecords) {
        removed = await options.backend.deleteRecords('metrics', keys);
        onProgress?.(keys.length, keys.length);
      } else {
        for (const [index, key] of keys.entries()) {
          if (await options.backend.deleteRecord('metrics', key)) removed += 1;
          onProgress?.(index + 1, keys.length);
        }
      }
      if (removed) options.onChanged?.();
      return removed;
    },
  };
}
