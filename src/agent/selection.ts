import type { SelectionSnapshot } from '../contracts/agent.js';
import { createSelectionSnapshot, isSnapshotExpired } from '../contracts/agent.js';
import type { ItemRef } from '../contracts/identity.js';
import { randomId } from './ids.js';
import { NON_BIBLIOGRAPHIC_ITEM_TYPES, type AgentLibraryEntry } from './types.js';

/**
 * 选择快照与文献过滤。
 *
 * 过滤规则（缺一不可）：
 * - 排除笔记、附件、批注、网页/快照条目；
 * - 排除已删除、订阅（feed）与插件占位条目；
 * - 排除子条目（有 parentItemKey 的附件/笔记），并且**不把父条目补进来**；
 * - 排除其他文库的条目；
 * - 按 libraryId + itemKey 去重。
 *
 * 被排除的数量以 `ignoredCount` 返回，供 Agent 向用户解释"为什么只有这些"。
 */

export interface FilteredSelection {
  items: ItemRef[];
  ignoredCount: number;
}

export function filterBibliographicEntries(
  entries: readonly AgentLibraryEntry[],
  libraryId: number,
): FilteredSelection {
  const items: ItemRef[] = [];
  const seen = new Set<string>();
  let ignoredCount = 0;

  for (const entry of entries) {
    const ref = entry.item;
    const key = `${ref.libraryId}/${ref.itemKey}`;
    const ignored =
      entry.item.libraryId !== libraryId ||
      entry.deleted ||
      entry.feed ||
      entry.placeholder ||
      entry.parentItemKey !== null ||
      NON_BIBLIOGRAPHIC_ITEM_TYPES.includes(entry.itemType) ||
      !entry.item.itemKey;
    if (ignored) {
      ignoredCount += 1;
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ libraryId: ref.libraryId, itemKey: ref.itemKey });
  }

  return { items, ignoredCount };
}

export type SnapshotLookup =
  | { status: 'ok'; snapshot: SelectionSnapshot }
  | { status: 'missing' }
  | { status: 'expired'; snapshot: SelectionSnapshot };

export interface SelectionSnapshotInput {
  libraryId: number;
  items: ItemRef[];
  ignoredCount: number;
  selectionVersion: string;
}

export interface SelectionSnapshotStore {
  create(input: SelectionSnapshotInput): SelectionSnapshot;
  get(snapshotId: string): SnapshotLookup;
  clear(): void;
  size(): number;
}

export interface SelectionSnapshotStoreOptions {
  instanceId: string;
  now(): string;
  ttlMs: number;
  /** 最多保留的快照数；超出时淘汰最早的，避免内存无限增长。 */
  maxEntries?: number;
}

export function createSelectionSnapshotStore(options: SelectionSnapshotStoreOptions): SelectionSnapshotStore {
  const maxEntries = Math.max(1, options.maxEntries ?? 32);
  const snapshots = new Map<string, SelectionSnapshot>();

  return {
    create(input) {
      while (snapshots.size >= maxEntries) {
        const oldest = snapshots.keys().next();
        if (!oldest.done) snapshots.delete(oldest.value);
        else break;
      }
      const snapshot = createSelectionSnapshot({
        snapshotId: `snap-${randomId(16)}`,
        instanceId: options.instanceId,
        libraryId: input.libraryId,
        items: input.items,
        createdAt: options.now(),
        ignoredCount: input.ignoredCount,
        selectionVersion: input.selectionVersion,
        ttlMs: options.ttlMs,
      });
      snapshots.set(snapshot.snapshotId, snapshot);
      return snapshot;
    },

    get(snapshotId) {
      const snapshot = snapshots.get(snapshotId);
      if (!snapshot) return { status: 'missing' };
      if (isSnapshotExpired(snapshot, options.now())) return { status: 'expired', snapshot };
      return { status: 'ok', snapshot };
    },

    clear() {
      snapshots.clear();
    },

    size() {
      return snapshots.size;
    },
  };
}
