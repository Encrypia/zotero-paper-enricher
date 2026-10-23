import { DEFAULT_NEW_TERM_CAPACITY } from '../../contracts/keywords.js';
import type { NewTermAddInput, NewTermAddResult, NewTermCollector, NewTermEntry } from './types.js';

function cloneEntry(entry: NewTermEntry): NewTermEntry {
  return { ...entry, sources: [...entry.sources], itemKeys: [...entry.itemKeys] };
}

/**
 * 新词容器：按归一后的词去重计数。
 *
 * 达到容量后 `add()` 返回 `'full'`，调用方必须暂停整批，而不是继续跑下一篇。
 */
export function createNewTermCollector(
  options: { capacity?: number; initial?: readonly NewTermEntry[] } = {},
): NewTermCollector {
  const capacity = Math.max(1, Math.trunc(options.capacity ?? DEFAULT_NEW_TERM_CAPACITY));
  const entries = new Map<string, NewTermEntry>();
  for (const entry of options.initial ?? []) entries.set(entry.normalized, cloneEntry(entry));

  return {
    capacity,
    get size(): number {
      return entries.size;
    },
    get isFull(): boolean {
      return entries.size >= capacity;
    },
    add(input: NewTermAddInput): NewTermAddResult {
      if (!input.normalized) return 'invalid';
      const existing = entries.get(input.normalized);
      if (existing) {
        existing.count += 1;
        existing.lastSeenAt = input.at;
        if (!existing.sources.includes(input.source)) existing.sources.push(input.source);
        if (!existing.itemKeys.includes(input.itemKey)) existing.itemKeys.push(input.itemKey);
        return 'existing';
      }
      if (entries.size >= capacity) return 'full';
      entries.set(input.normalized, {
        normalized: input.normalized,
        display: input.term,
        language: input.language,
        category: input.category,
        sources: [input.source],
        count: 1,
        itemKeys: [input.itemKey],
        firstSeenAt: input.at,
        lastSeenAt: input.at,
      });
      return 'added';
    },
    entries(): NewTermEntry[] {
      return [...entries.values()].map(cloneEntry);
    },
    clear(): void {
      entries.clear();
    },
    remove(normalized: string): boolean {
      return entries.delete(normalized);
    },
  };
}
