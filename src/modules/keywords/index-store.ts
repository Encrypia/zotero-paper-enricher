import type { KeywordIndexStore, StoredKeywordIndex } from './types.js';

function cloneRecord(record: StoredKeywordIndex): StoredKeywordIndex {
  return {
    itemKey: record.itemKey,
    identity: { ...record.identity, journal: { ...record.identity.journal, aliases: [...record.identity.journal.aliases] } },
    collections: [...record.collections],
    index: {
      ...record.index,
      topics: [...record.index.topics],
      methods: [...record.index.methods],
      tasks: [...record.index.tasks],
      objects: [...record.index.objects],
      datasets: [...record.index.datasets],
      metrics: [...record.index.metrics],
      conclusions: [...record.index.conclusions],
    },
  };
}

/** 索引同样全库全局：一个条目只有一条索引，检索时按收藏夹筛选。 */
export function createMemoryKeywordIndexStore(
  initial: readonly StoredKeywordIndex[] = [],
): KeywordIndexStore {
  const records = new Map<string, StoredKeywordIndex>();
  for (const record of initial) records.set(record.itemKey, cloneRecord(record));

  return {
    get(itemKey: string): StoredKeywordIndex | null {
      const record = records.get(itemKey);
      return record ? cloneRecord(record) : null;
    },
    put(record: StoredKeywordIndex): void {
      records.set(record.itemKey, cloneRecord(record));
    },
    all(): StoredKeywordIndex[] {
      return [...records.values()].map(cloneRecord);
    },
    remove(itemKey: string): boolean {
      return records.delete(itemKey);
    },
    replaceAll(next: readonly StoredKeywordIndex[]): void {
      records.clear();
      for (const record of next) records.set(record.itemKey, cloneRecord(record));
    },
    size(): number {
      return records.size;
    },
    clear(): void {
      records.clear();
    },
  };
}

/** 归一表版本变化后，旧索引必须失效并重建。 */
export function isIndexStale(record: StoredKeywordIndex, taxonomyVersion: string): boolean {
  return record.index.taxonomyVersion !== taxonomyVersion;
}
