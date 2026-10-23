import type { WorkIdentity } from '../../contracts/identity.js';
import type { DraftCitationEntry, DraftResolution } from './types.js';
import { normalizeTitle, workKeyOrTitle } from './work-key.js';

const YEAR_PATTERN = /(?:19|20)\d{2}/;
const TRAILING_YEAR = /^(.*?)[\s,]+\(?((?:19|20)\d{2})\)?$/;

function tokensOf(value: string): string[] {
  const normalized = normalizeTitle(value);
  if (!normalized) return [];
  return normalized.split(' ').filter((token) => token.length > 1);
}

/**
 * 解析草稿引用清单的一行。
 *
 * 支持：
 * - `标题 | 作者 | 2020`
 * - `标题; 作者; 2020`
 * - `标题 (2020)` / `标题, 2020`
 * - 纯标题
 *
 * 只做标题 + 可选作者/年份的宽松解析；解析不出标题的行返回 null。
 */
export function parseDraftCitationKey(raw: string): DraftCitationEntry | null {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return null;

  const segments = text
    .split(/[|;]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  let title = segments[0] ?? '';
  let author: string | null = null;
  let year: number | null = null;

  for (const segment of segments.slice(1)) {
    if (YEAR_PATTERN.test(segment) && /^(19|20)\d{2}$/.test(segment)) {
      year = year ?? Number(segment);
      continue;
    }
    if (!author) author = segment;
  }

  if (segments.length === 1) {
    const matched = title.match(TRAILING_YEAR);
    if (matched?.[1] && matched[2]) {
      title = matched[1].trim();
      year = Number(matched[2]);
    }
  }

  title = title.replace(/^["'“”‘’]+/, '').replace(/["'“”‘’]+$/, '').trim();
  if (!title) return null;
  return { raw: text, title, author, year };
}

interface EntryMatch {
  work: WorkIdentity;
  score: number;
}

function authorMatches(entry: DraftCitationEntry, work: WorkIdentity): boolean {
  if (!entry.author) return true;
  const entryAuthor = normalizeTitle(entry.author);
  if (!entryAuthor) return true;
  return work.authors.some((author) => {
    const workAuthor = normalizeTitle(author);
    if (!workAuthor) return false;
    return workAuthor.includes(entryAuthor) || entryAuthor.includes(workAuthor);
  });
}

function matchEntry(entry: DraftCitationEntry, work: WorkIdentity): EntryMatch | null {
  if (entry.year !== null && work.year !== null && entry.year !== work.year) return null;

  const entryTitle = normalizeTitle(entry.title);
  const workTitle = normalizeTitle(work.title);
  if (entryTitle && workTitle && entryTitle === workTitle) return { work, score: 1 };

  const entryTokens = tokensOf(entry.title);
  const workTokens = tokensOf(work.title ?? '');
  if (!entryTokens.length || !workTokens.length) return null;
  const workTokenSet = new Set(workTokens);
  let hits = 0;
  for (const token of entryTokens) if (workTokenSet.has(token)) hits += 1;
  const overlap = hits / entryTokens.length;

  const required = authorMatches(entry, work) ? 0.85 : 0.95;
  if (overlap >= required) return { work, score: overlap };
  return null;
}

export interface DraftMatchOptions {
  minimumCoverage: number;
}

/**
 * 把草稿引用清单匹配到已知作品（候选 + 种子 + 收藏夹内条目）。
 *
 * 匹配不上的条目不猜、不当作「已核验未引用」，而是计入 `unmatched` 并拉低覆盖率。
 * 覆盖率低于阈值时 `sufficient=false`，调用方必须降级为 `partial` 并把候选标为「疑似未引用」。
 */
export function resolveDraftCitations(
  keys: readonly string[],
  knownWorks: readonly WorkIdentity[],
  options: DraftMatchOptions,
): DraftResolution {
  const threshold = Number.isFinite(options.minimumCoverage) ? options.minimumCoverage : 0.8;
  const uniqueKeys = [...new Set(keys.map((key) => key.trim()).filter(Boolean))];
  const entries = uniqueKeys
    .map(parseDraftCitationKey)
    .filter((entry): entry is DraftCitationEntry => entry !== null);

  const citedKeys = new Set<string>();
  const matched: DraftCitationEntry[] = [];
  const unmatched: DraftCitationEntry[] = [];
  const parsedRaws = new Set(entries.map((entry) => entry.raw));

  for (const key of uniqueKeys) {
    if (!parsedRaws.has(key.trim())) unmatched.push({ raw: key, title: '', author: null, year: null });
  }

  for (const entry of entries) {
    let best: EntryMatch | null = null;
    for (const work of knownWorks) {
      const candidate = matchEntry(entry, work);
      if (!candidate) continue;
      if (!best || candidate.score > best.score) best = candidate;
    }
    if (best) {
      matched.push(entry);
      citedKeys.add(workKeyOrTitle(best.work));
    } else {
      unmatched.push(entry);
    }
  }

  const total = matched.length + unmatched.length;
  const ratio = total === 0 ? 0 : matched.length / total;
  return {
    entries,
    matched,
    unmatched,
    citedKeys,
    ratio,
    sufficient: total > 0 && ratio >= threshold,
    threshold,
  };
}

/** 覆盖率说明文案：数字必须真实，不得用「未收录」代替「未引用」。 */
export function describeDraftCoverage(resolution: DraftResolution): string {
  const total = resolution.matched.length + resolution.unmatched.length;
  const percent = total === 0 ? 0 : Math.round(resolution.ratio * 100);
  const head = `草稿引用清单可匹配 ${resolution.matched.length}/${total} 条（${percent}%，阈值 ${Math.round(
    resolution.threshold * 100,
  )}%）`;
  if (resolution.sufficient) return head;
  return `${head}；覆盖不足，剩余候选只能标为「疑似未被草稿引用」，不得判定为未引用`;
}
