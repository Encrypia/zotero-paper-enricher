import { readJsonPref, writeJsonPref, type PrefAccess } from './adapters/prefs.js';
import { normalizeDoiText } from '../contracts/identity.js';

/**
 * 「全来源无记录」DOI 的负缓存。
 *
 * 背景：示例/测试 DOI 或查询后确认无记录的 DOI，每轮补全都会重新请求所有来源，
 * 既慢又刷 404。这里按规范化 DOI 记录失败时间，TTL 内补全直接跳过（不发请求），
 * 用户可手动清除缓存强制重查。
 */
export interface DoiNegativeCache {
  /** 该 DOI 是否仍在负缓存有效期内。 */
  read(doi: string): boolean;
  /** 记录一次「全来源无记录」；`reason` 只用于诊断，不外发。 */
  write(doi: string, reason: string): void;
  /** 清除全部缓存，返回清除条数。 */
  clearAll(): number;
  /** 当前有效条目数（用于界面按钮提示）。 */
  size(): number;
}

export interface DoiNegativeCacheOptions {
  /** 缓存有效期，默认 7 天。 */
  ttlMs?: number;
  /** 最多保留条目数，默认 500（超出丢弃最旧）。 */
  maxEntries?: number;
  now?: () => number;
}

const CACHE_KEY = 'state.doiNegative';
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX = 500;

interface CacheEntry {
  at: number;
  reason: string;
}

export function createDoiNegativeCache(prefs: PrefAccess, options: DoiNegativeCacheOptions = {}): DoiNegativeCache {
  const ttlMs = options.ttlMs && options.ttlMs > 0 ? options.ttlMs : DEFAULT_TTL_MS;
  const maxEntries = options.maxEntries && options.maxEntries > 0 ? options.maxEntries : DEFAULT_MAX;
  const now = options.now ?? (() => Date.now());

  const readEntries = (): Record<string, CacheEntry> => {
    const raw = readJsonPref<Record<string, CacheEntry>>(prefs, CACHE_KEY, {});
    const at = now();
    const live: Record<string, CacheEntry> = {};
    for (const [doi, entry] of Object.entries(raw ?? {})) {
      if (!entry || typeof entry.at !== 'number' || at - entry.at >= ttlMs) continue;
      live[doi] = entry;
    }
    return live;
  };

  const keyOf = (doi: string): string | null => normalizeDoiText(doi);

  return {
    read(doi) {
      const key = keyOf(doi);
      if (!key) return false;
      return Boolean(readEntries()[key]);
    },
    write(doi, reason) {
      const key = keyOf(doi);
      if (!key) return;
      const entries = readEntries();
      entries[key] = { at: now(), reason: String(reason ?? '').slice(0, 200) };
      const trimmed = Object.entries(entries)
        .sort((left, right) => left[1].at - right[1].at)
        .slice(-maxEntries);
      writeJsonPref(prefs, CACHE_KEY, Object.fromEntries(trimmed));
    },
    clearAll() {
      const entries = readEntries();
      const count = Object.keys(entries).length;
      writeJsonPref(prefs, CACHE_KEY, {});
      return count;
    },
    size() {
      return Object.keys(readEntries()).length;
    },
  };
}
