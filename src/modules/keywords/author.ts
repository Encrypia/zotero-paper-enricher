import type { AuthorKeywordCollection, AuthorKeywordInput } from './types.js';
import { isPluginTag, normalizeTerm, splitKeywordList } from './text.js';

/**
 * 逐行匹配 `keywords:` 字段。
 *
 * Zotero Linter 等工具可能重排 `extra` 的行序，因此这里只按行匹配，绝不按位置取值。
 */
const KEYWORD_LINE = /^\s*keywords?\s*[:：]\s*(.*)$/iu;

export const AUTHOR_EXTRA_FIELD = 'keywords';

export function parseExtraKeywords(extra: string | null | undefined): string[] {
  if (!extra) return [];
  const terms: string[] = [];
  for (const line of String(extra).split(/\r?\n/u)) {
    const match = KEYWORD_LINE.exec(line);
    if (!match) continue;
    for (const term of splitKeywordList(match[1] ?? '')) terms.push(term);
  }
  return terms;
}

/**
 * 收集作者关键词：`extra` 的 `keywords:` 行优先，没有时才退回条目 tags。
 *
 * - `pe/` 前缀的插件标签一律排除，避免把插件自己写的标签当成作者关键词；
 * - 两种来源都保留在返回值里，便于界面说明实际用了哪一种。
 */
export function collectAuthorKeywords(input: AuthorKeywordInput): AuthorKeywordCollection {
  const fromExtra = parseExtraKeywords(input.extra);
  const fromTags: string[] = [];
  const excludedTags: string[] = [];
  for (const raw of input.tags ?? []) {
    const tag = String(raw ?? '').trim();
    if (!tag) continue;
    if (isPluginTag(tag)) {
      excludedTags.push(tag);
      continue;
    }
    fromTags.push(tag);
  }

  const notes: string[] = [];
  const chosen: { term: string; evidenceRef: string }[] = [];
  const seen = new Set<string>();
  const push = (term: string, evidenceRef: string): void => {
    const normalized = normalizeTerm(term);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    chosen.push({ term: term.trim(), evidenceRef });
  };

  if (fromExtra.length > 0) {
    for (const term of fromExtra) push(term, `author:extra:${AUTHOR_EXTRA_FIELD}:${normalizeTerm(term)}`);
    if (fromTags.length > 0) notes.push('已使用 extra 的 keywords: 行，条目 tags 仅作参考未采用');
  } else {
    for (const tag of fromTags) push(tag, `author:tag:${tag}`);
    if (fromTags.length > 0) notes.push('extra 中没有 keywords: 行，改用条目 tags');
  }
  if (excludedTags.length > 0) notes.push(`已排除 ${excludedTags.length} 个 pe/ 前缀的插件标签`);
  if (chosen.length === 0) notes.push('没有作者关键词');

  return {
    terms: chosen.map((entry) => entry.term),
    fromExtra,
    fromTags,
    evidenceRefs: chosen.map((entry) => entry.evidenceRef),
    excludedTags,
    notes,
  };
}
