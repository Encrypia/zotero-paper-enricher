import { itemRefKey, type ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { StorageService } from '../../contracts/storage.js';
import { hasUsableValue } from '../../contracts/status.js';

const normalize = (text: string): string => text.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/gu, '').replace(/\s+/gu, ' ').trim().toLowerCase();
const wordCharacter = /[\p{L}\p{N}_]/u;

function matches(title: string, term: string): boolean {
  if (!term) return false;
  if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(term)) return title.includes(term);
  let offset = title.indexOf(term);
  while (offset >= 0) {
    if (!wordCharacter.test(title[offset - 1] ?? '') && !wordCharacter.test(title[offset + term.length] ?? '')) return true;
    offset = title.indexOf(term, offset + 1);
  }
  return false;
}

/** 只读本次种子的索引，单次推荐内只加载一次；不检索收藏夹或全库。 */
export function createSelectedKeywordProbe(storage: StorageService, items: readonly ItemRef[], ctx: JobContext) {
  let loaded: Promise<{ terms: Map<string, Set<string>>; available: boolean; failure: boolean }> | undefined;
  async function load() {
    const terms = new Map<string, Set<string>>();
    let available = false;
    let failure = false;
    if (!storage.keywords) return { terms, available, failure };
    const seen = new Set<string>();
    for (const item of items) {
      if (ctx.signal.aborted) break;
      const key = itemRefKey(item)!;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const result = await storage.keywords.readItemIndex(item, ctx);
        if (!hasUsableValue(result.status) || !result.value) {
          if (result.status === 'failed' || result.status === 'partial') failure = true;
          continue;
        }
        available = true;
        if (result.status === 'partial') failure = true;
        const index = result.value;
        for (const entry of [...index.topics, ...index.methods, ...index.tasks, ...index.objects, ...index.datasets, ...index.metrics, ...index.conclusions]) {
          for (const text of [entry.normalized || entry.term]) {
            const term = normalize(text);
            if (!term) continue;
            const related = terms.get(term) ?? new Set<string>();
            related.add(item.itemKey);
            terms.set(term, related);
          }
        }
      } catch {
        failure = true;
      }
    }
    return { terms, available, failure };
  }
  return async (title: string) => {
    const data = await (loaded ??= load());
    const related = new Set<string>();
    let count = 0;
    for (const [term, items] of data.terms) {
      if (!matches(normalize(title), term)) continue;
      count++;
      for (const key of items) related.add(key);
    }
    return {
      count: data.available ? count : null,
      relatedItemKeys: [...related].sort(),
      failure: data.failure,
      failureNote: data.failure ? '所选文献关键词索引读取不完整' : data.available ? null : '所选文献尚无 AI 关键词索引',
    };
  };
}
