import { MAX_READER_TAGS, namespacedTag, type KeywordSource, type KeywordTerm } from '../../contracts/keywords.js';
import { normalizeTerm } from './text.js';
import type { KeywordCandidate } from './types.js';

/** 作者原词优先，其次词库命中，最后才是模型推断。 */
export const SOURCE_PRIORITY: Record<KeywordSource, number> = {
  author: 0,
  extracted: 1,
  alias: 2,
  model: 3,
};

export function orderCandidates(candidates: readonly KeywordCandidate[]): KeywordCandidate[] {
  return candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => SOURCE_PRIORITY[a.candidate.source] - SOURCE_PRIORITY[b.candidate.source] || a.index - b.index)
    .map((entry) => entry.candidate);
}

/** 默认勾选前 limit 个（作者优先），其余保留但默认不勾选。 */
export function markDefaultSelection(candidates: readonly KeywordCandidate[], limit: number): KeywordCandidate[] {
  const ordered = orderCandidates(candidates);
  const chosen = new Set(ordered.slice(0, Math.max(0, limit)));
  return ordered.map((candidate) => ({ ...candidate, defaultSelected: chosen.has(candidate) }));
}

export interface LimitEnforcement {
  accepted: KeywordTerm[];
  rejected: { term: string; reason: string }[];
}

/**
 * 每篇关键词上限：超限时明确拒绝，不做静默截断。
 * 界面可先用 markDefaultSelection 预勾选，让用户自己决定取舍。
 */
export function enforceKeywordLimit(terms: readonly KeywordTerm[], limit: number): LimitEnforcement {
  const max = Math.max(1, Math.trunc(limit));
  const unique: KeywordTerm[] = [];
  const seen = new Set<string>();
  for (const term of terms) {
    if (seen.has(term.normalized)) continue;
    seen.add(term.normalized);
    unique.push(term);
  }
  if (unique.length <= max) return { accepted: unique, rejected: [] };
  return {
    accepted: [],
    rejected: unique.slice(max).map((term) => ({
      term: term.term,
      reason: `超出每篇 ${max} 个关键词上限，未写入任何关键词`,
    })),
  };
}

/** 读者可见标签数：默认 8，且永远不超过契约上限。 */
export function clampReaderTagLimit(limit: number | null | undefined, fallback: number): number {
  const base = typeof limit === 'number' && Number.isFinite(limit) ? Math.trunc(limit) : Math.trunc(fallback);
  return Math.min(MAX_READER_TAGS, Math.max(1, base));
}

/**
 * 生成读者可见标签：只取用户勾选的术语，按来源优先级排序，去重并限量。
 * 全部带 `pe/` 命名空间，绝不产出用户命名空间的标签。
 */
export function selectReaderTags(terms: readonly KeywordTerm[], limit?: number | null): string[] {
  const max = clampReaderTagLimit(limit, MAX_READER_TAGS);
  const ordered = terms
    .map((term, index) => ({ term, index }))
    .sort((a, b) => SOURCE_PRIORITY[a.term.source] - SOURCE_PRIORITY[b.term.source] || a.index - b.index);
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const { term } of ordered) {
    const normalized = normalizeTerm(term.term);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    tags.push(namespacedTag(term.term.trim()));
    if (tags.length >= max) break;
  }
  return tags;
}
