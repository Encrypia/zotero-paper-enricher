import type { AiStructuredResponse } from '../../contracts/ai.js';
import type { Provenance } from '../../contracts/provenance.js';

export interface AiCacheEntry {
  /** 组合键：调用方 cacheKey + 请求指纹。 */
  key: string;
  cacheKey: string;
  fingerprint: string;
  response: AiStructuredResponse<unknown>;
  provenance: Provenance;
  storedAtMs: number;
}

export interface AiCache {
  get(key: string): AiCacheEntry | null;
  set(entry: AiCacheEntry): void;
  invalidate(cacheKey?: string): number;
  size(): number;
}

/**
 * 会话内存 LRU。不落盘、不跨会话复用。
 *
 * 组合键包含请求指纹，所以同一 cacheKey 下材料、模型或结构变化都会自然失效。
 */
export function createAiCache(capacity: number): AiCache {
  const limit = Math.max(1, Math.trunc(capacity));
  const entries = new Map<string, AiCacheEntry>();

  const evictIfNeeded = (): void => {
    while (entries.size > limit) {
      const oldest = entries.keys().next();
      if (oldest.done) return;
      entries.delete(oldest.value);
    }
  };

  return {
    get(key: string): AiCacheEntry | null {
      const entry = entries.get(key);
      if (!entry) return null;
      entries.delete(key);
      entries.set(key, entry);
      return entry;
    },
    set(entry: AiCacheEntry): void {
      entries.delete(entry.key);
      entries.set(entry.key, entry);
      evictIfNeeded();
    },
    invalidate(cacheKey?: string): number {
      if (cacheKey === undefined) {
        const removed = entries.size;
        entries.clear();
        return removed;
      }
      let removed = 0;
      for (const [key, entry] of entries) {
        if (entry.cacheKey === cacheKey) {
          entries.delete(key);
          removed += 1;
        }
      }
      return removed;
    },
    size(): number {
      return entries.size;
    },
  };
}
