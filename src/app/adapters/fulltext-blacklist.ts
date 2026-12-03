import type { ItemRef } from '../../contracts/identity.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from './prefs.js';

/**
 * 「查找全文」的手动取消黑名单。
 *
 * 用户在进度窗口里点某一行的「取消」时，这条文献记进黑名单；下次「查找全文」时，
 * 只有勾选了「跳过失败项目」才会跳过黑名单里的文献，不勾选就照旧完整扫描一遍。
 *
 * 存在 prefs（JSON），不写 Zotero 数据库；最多保留最近 `MAX_ENTRIES` 条。
 */
export const BLACKLIST_PREF = 'fulltext.cancelled';

/** 进度窗口里「跳过失败项目」勾选框的持久化值。 */
export const SKIP_FAILED_PREF = 'fulltext.skipFailed';

const MAX_ENTRIES = 1000;

interface StoredEntry {
  k: string;
  at: string;
}

export interface FulltextBlacklist {
  has(ref: ItemRef): boolean;
  add(ref: ItemRef): void;
  remove(ref: ItemRef): void;
  clear(): void;
  size(): number;
  list(): Array<{ libraryId: number; itemKey: string; at: string }>;
}

function refKey(ref: ItemRef): string {
  return `${ref.libraryId}/${ref.itemKey}`;
}

function readEntries(prefs: PrefAccess): StoredEntry[] {
  const raw = readJsonPref<unknown>(prefs, BLACKLIST_PREF, []);
  if (!Array.isArray(raw)) return [];
  const entries: StoredEntry[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const key = (row as { k?: unknown }).k;
    if (typeof key !== 'string' || !key.trim()) continue;
    const at = (row as { at?: unknown }).at;
    entries.push({ k: key, at: typeof at === 'string' ? at : '' });
  }
  return entries;
}

function writeEntries(prefs: PrefAccess, entries: StoredEntry[]): void {
  writeJsonPref(prefs, BLACKLIST_PREF, entries.slice(-MAX_ENTRIES));
}

/** 读「跳过失败项目」开关；未设置或坏值时按 false（保持原来完整扫描的行为）。 */
export function readSkipFailed(prefs: PrefAccess): boolean {
  return readJsonPref<unknown>(prefs, SKIP_FAILED_PREF, false) === true;
}

export function writeSkipFailed(prefs: PrefAccess, value: boolean): void {
  writeJsonPref(prefs, SKIP_FAILED_PREF, value === true);
}

/**
 * 黑名单读写。每次操作都重新读 prefs：进度窗口里取消一条就立即落盘，
 * 不依赖运行结束才保存（窗口中途被关掉也不会丢）。
 */
export function createFulltextBlacklist(
  prefs: PrefAccess,
  now: () => string = () => new Date().toISOString(),
): FulltextBlacklist {
  return {
    has(ref) {
      const key = refKey(ref);
      return readEntries(prefs).some((entry) => entry.k === key);
    },
    add(ref) {
      const key = refKey(ref);
      if (!key.trim() || key.endsWith('/')) return;
      const entries = readEntries(prefs).filter((entry) => entry.k !== key);
      entries.push({ k: key, at: now() });
      writeEntries(prefs, entries);
    },
    remove(ref) {
      const key = refKey(ref);
      const entries = readEntries(prefs).filter((entry) => entry.k !== key);
      writeEntries(prefs, entries);
    },
    clear() {
      writeEntries(prefs, []);
    },
    size() {
      return readEntries(prefs).length;
    },
    list() {
      return readEntries(prefs).flatMap((entry) => {
        const slash = entry.k.indexOf('/');
        if (slash <= 0) return [];
        const libraryId = Number(entry.k.slice(0, slash));
        const itemKey = entry.k.slice(slash + 1);
        if (!Number.isInteger(libraryId) || !itemKey) return [];
        return [{ libraryId, itemKey, at: entry.at }];
      });
    },
  };
}
