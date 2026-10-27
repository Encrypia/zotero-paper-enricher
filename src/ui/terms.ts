import type { KeywordIndex } from '../contracts/keywords.js';
import type { JobContext } from '../contracts/jobs.js';

export const MAX_AI_TAGS = 10;
export function termKey(value: string): string {
  return value.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '').trim().replace(/\s+/g, ' ').toLowerCase();
}
export interface TermEntry { term: string; aliases: string[] }
/** Internal window adapter, not a public Agent contract. */
export interface TermLibrary {
  list(ctx: JobContext): Promise<TermEntry[]>;
  add(term: string, ctx: JobContext): Promise<void>;
  remove(term: string, ctx: JobContext): Promise<void>;
  merge(from: string, target: string, ctx: JobContext): Promise<void>;
  canonicalize(index: KeywordIndex, ctx: JobContext): Promise<KeywordIndex>;
  pending(): string[];
  savePending(terms: readonly string[]): void;
}

/** Similarity suggests candidates only; it never creates an alias automatically. */
export function similarTerms(query: string, candidates: readonly string[]): string[] {
  const a = termKey(query);
  const grams = (s: string) => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
  const left = grams(a);
  return [...new Map(candidates.map(term => [termKey(term), term])).values()].filter(term => {
    const b = termKey(term); if (a === b) return false;
    if (a.length < 4 || b.length < 4) return a.replace(/[\s-]/g, '') === b.replace(/[\s-]/g, '');
    const right = grams(b); const shared = [...left].filter(g => right.has(g)).length;
    return shared * 2 / Math.max(1, left.size + right.size) >= 0.65;
  }).slice(0, 12);
}

/**
 * 把一组词条按「互相相似」聚成若干组（并查集）。
 *
 * 只做候选分组，是否合并、谁是主词条完全由用户决定；单条成组的词不返回，
 * 所以结果里每组至少两个词。返回顺序遵循传入顺序，便于界面稳定显示。
 */
export function groupSimilarTerms(terms: readonly string[]): string[][] {
  const unique = [...new Map(terms.filter(term => termKey(term)).map(term => [termKey(term), term.trim()])).values()];
  const parent = unique.map((_, index) => index);
  const find = (index: number): number => {
    let current = index;
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]!]!;
      current = parent[current]!;
    }
    return current;
  };
  const union = (left: number, right: number): void => {
    const a = find(left), b = find(right);
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  };

  for (let i = 0; i < unique.length; i += 1) {
    const others = unique.slice(i + 1);
    for (const match of similarTerms(unique[i]!, others)) {
      const index = unique.findIndex(term => termKey(term) === termKey(match));
      if (index > i) union(i, index);
    }
  }

  const groups = new Map<number, string[]>();
  unique.forEach((term, index) => {
    const root = find(index);
    const bucket = groups.get(root) ?? [];
    bucket.push(term);
    groups.set(root, bucket);
  });
  return [...groups.values()].filter(group => group.length > 1);
}
