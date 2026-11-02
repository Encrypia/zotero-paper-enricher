/**
 * 本地标识解析。只做规范化与校验，不发任何网络请求。
 *
 * DOI 规则沿用 legacy/0.1.2/core.js：
 * 去 `https://doi.org/` 前缀 → 去 `doi:` 前缀 → decodeURIComponent → 正则校验 → 小写。
 */

export const DOI_PATTERN = /^10\.\d{4,9}\/[^\s<>"\u0000-\u001f]+$/i;

const DOI_IN_TEXT = /10\.\d{4,9}\/[^\s<>"',，。；\]]+/gi;
const PMID_PATTERN = /^\d{1,8}$/;
const ARXIV_NEW_PATTERN = /^\d{4}\.\d{4,5}$/;
const ARXIV_OLD_PATTERN = /^[a-z][a-z-]*(?:\.[A-Za-z]{2})?\/\d{7}$/;
const OPENALEX_PATTERN = /^[Ww]\d{1,12}$/;
const SEMANTIC_SCHOLAR_PATTERN = /^[0-9a-f]{40}$/i;
const TRAILING_PUNCTUATION = /[.;\u3002]+$/u;

export function normalizeDoi(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  let candidate = String(value).trim();
  if (!candidate) return null;
  candidate = candidate
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi\s*:\s*/i, '')
    .trim();
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // 解码失败时保留原文，交给正则判定
  }
  candidate = candidate.replace(/^doi\s*:\s*/i, '').trim();
  if (!candidate) return null;
  return DOI_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
}

/** 从任意文本中提取 DOI（含结尾标点清理），按出现顺序去重。 */
export function extractDoiCandidates(text: string | null | undefined): string[] {
  if (!text) return [];
  const matches = String(text).match(DOI_IN_TEXT) ?? [];
  const result: string[] = [];
  for (const match of matches) {
    let cleaned = match.replace(TRAILING_PUNCTUATION, '');
    // Parentheses belong to many registered DOI suffixes. Remove only an
    // unmatched closing wrapper, never an internal or balanced parenthesis.
    while (cleaned.endsWith(')') && (cleaned.match(/\)/g)?.length ?? 0) > (cleaned.match(/\(/g)?.length ?? 0)) {
      cleaned = cleaned.slice(0, -1).replace(TRAILING_PUNCTUATION, '');
    }
    const candidate = normalizeDoi(cleaned);
    if (candidate && !result.includes(candidate)) result.push(candidate);
  }
  return result;
}

export function normalizePmid(value: string | null | undefined): string | null {
  if (!value) return null;
  const candidate = String(value)
    .trim()
    .replace(/^https?:\/\/(?:www\.)?(?:pubmed\.ncbi\.nlm\.nih\.gov|europepmc\.org\/article\/med)\//i, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/^(?:pmid|pubmed\s*id|pubmed)\s*:?\s*/i, '')
    .trim();
  return PMID_PATTERN.test(candidate) ? candidate : null;
}

export function normalizeArxivId(value: string | null | undefined): string | null {
  if (!value) return null;
  const candidate = String(value)
    .trim()
    .replace(/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\//i, '')
    .replace(/^arxiv\s*:\s*/i, '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.pdf$/i, '')
    .replace(/v\d+$/i, '')
    .trim();
  if (ARXIV_NEW_PATTERN.test(candidate) || ARXIV_OLD_PATTERN.test(candidate)) return candidate;
  return null;
}

export function normalizeOpenAlexId(value: string | null | undefined): string | null {
  if (!value) return null;
  const candidate = String(value)
    .trim()
    .replace(/^https?:\/\/(?:api\.)?openalex\.org\/(?:works\/)?/i, '')
    .replace(/^openalex\s*:\s*/i, '')
    .trim();
  if (!OPENALEX_PATTERN.test(candidate)) return null;
  return `W${candidate.slice(1)}`;
}

export function normalizeSemanticScholarId(value: string | null | undefined): string | null {
  if (!value) return null;
  const candidate = String(value)
    .trim()
    .replace(/^https?:\/\/(?:www\.)?semanticscholar\.org\/\S*\//i, '')
    .replace(/^semantic\s*scholar\s*:\s*/i, '')
    .replace(/^s2\s*:\s*/i, '')
    .trim();
  return SEMANTIC_SCHOLAR_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
}

/** 条目与外部记录共用的标识查询。缺失一律 null。 */
export interface IdentifierQuery {
  doi: string | null;
  pmid: string | null;
  arxivId: string | null;
  openAlexId: string | null;
  semanticScholarId: string | null;
}

export interface ExtraEntry {
  key: string;
  value: string;
}

/** 解析 Zotero Extra 的 `键: 值` 行；无法识别的行忽略。 */
export function parseExtraLines(extra: string | null | undefined): ExtraEntry[] {
  if (!extra) return [];
  const entries: ExtraEntry[] = [];
  for (const line of String(extra).split(/\r?\n/)) {
    const match = /^\s*([A-Za-z][A-Za-z _-]*?)\s*[:：]\s*(.+?)\s*$/.exec(line);
    if (!match) continue;
    const key = (match[1] ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
    const value = (match[2] ?? '').trim();
    if (key && value) entries.push({ key, value });
  }
  return entries;
}

const EXTRA_KEYS = {
  pmid: ['pmid', 'pubmed', 'pubmed id'],
  arxiv: ['arxiv', 'arxiv id'],
  openalex: ['openalex', 'openalex id', 'openalex work id'],
  semanticScholar: ['semantic scholar', 'semantic scholar id', 'semanticscholar', 's2', 's2 paper id'],
} as const;

export interface IdentifierHarvest extends IdentifierQuery {
  doiCandidates: string[];
  pmidCandidates: string[];
  arxivCandidates: string[];
  openAlexCandidates: string[];
  semanticScholarCandidates: string[];
  /** 同一条目内互相矛盾的标识，需人工复核。 */
  conflicts: string[];
}

function pushUnique(target: string[], value: string | null): void {
  if (value && !target.includes(value)) target.push(value);
}

/**
 * 从条目字段与 Extra 解析全部标识。
 *
 * - DOI 取 DOI 字段、url 与 Extra 中出现的所有值；
 * - PMID/arXiv/OpenAlex/语义学者只从 Extra 的键值行解析；
 * - 同一标识出现多个不同值时记入 conflicts，仍保留首个值供展示。
 */
export function harvestIdentifiers(input: {
  fields: Readonly<Record<string, string | null>>;
}): IdentifierHarvest {
  const fields = input.fields;
  const extra = fields.extra ?? fields.Extra ?? null;

  const doiCandidates: string[] = [];
  const pmidCandidates: string[] = [];
  const arxivCandidates: string[] = [];
  const openAlexCandidates: string[] = [];
  const semanticScholarCandidates: string[] = [];

  const addDoi = (value: string | null | undefined): void => pushUnique(doiCandidates, normalizeDoi(value));
  const addDoisFromText = (text: string | null | undefined): void => {
    for (const doi of extractDoiCandidates(text)) pushUnique(doiCandidates, doi);
  };
  const addValue = (target: string[], value: string | null | undefined, normalize: (input: string | null | undefined) => string | null): void =>
    pushUnique(target, normalize(value));

  addDoi(fields.DOI ?? fields.doi ?? null);
  addDoisFromText(extra);
  // Publisher view routes are URL syntax, not part of the DOI. Only remove the
  // known route on the matching publisher host; raw DOI suffixes remain valid.
  const sourceUrl = fields.url ?? '';
  let identifierUrl = sourceUrl;
  try {
    const parsed = new URL(sourceUrl);
    if (/(^|\.)degruyter(?:brill)?\.com$/i.test(parsed.hostname)) {
      parsed.pathname = parsed.pathname.replace(/\/(?:html|pdf|xml)\/?$/i, '');
      identifierUrl = parsed.origin + parsed.pathname;
    }
  } catch { /* A non-URL is still processed by the regular identifier parser. */ }
  addDoisFromText(identifierUrl);

  for (const entry of parseExtraLines(extra)) {
    if (entry.key === 'doi') {
      addDoi(entry.value);
    } else if ((EXTRA_KEYS.pmid as readonly string[]).includes(entry.key)) {
      addValue(pmidCandidates, entry.value, normalizePmid);
    } else if ((EXTRA_KEYS.arxiv as readonly string[]).includes(entry.key)) {
      addValue(arxivCandidates, entry.value, normalizeArxivId);
    } else if ((EXTRA_KEYS.openalex as readonly string[]).includes(entry.key)) {
      addValue(openAlexCandidates, entry.value, normalizeOpenAlexId);
    } else if ((EXTRA_KEYS.semanticScholar as readonly string[]).includes(entry.key)) {
      addValue(semanticScholarCandidates, entry.value, normalizeSemanticScholarId);
    }
  }

  const conflicts: string[] = [];
  const conflictOf = (label: string, values: readonly string[]): void => {
    if (values.length > 1) conflicts.push(`${label} 标识冲突：${values.join(' / ')}`);
  };
  conflictOf('DOI', doiCandidates);
  conflictOf('PMID', pmidCandidates);
  conflictOf('arXiv', arxivCandidates);
  conflictOf('OpenAlex', openAlexCandidates);
  conflictOf('语义学者', semanticScholarCandidates);

  return {
    doi: doiCandidates[0] ?? null,
    pmid: pmidCandidates[0] ?? null,
    arxivId: arxivCandidates[0] ?? null,
    openAlexId: openAlexCandidates[0] ?? null,
    semanticScholarId: semanticScholarCandidates[0] ?? null,
    doiCandidates,
    pmidCandidates,
    arxivCandidates,
    openAlexCandidates,
    semanticScholarCandidates,
    conflicts,
  };
}
