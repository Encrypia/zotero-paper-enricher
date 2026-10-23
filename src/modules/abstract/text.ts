import {
  PDF_ABSTRACT_MAX_CHARACTERS,
  PDF_ABSTRACT_MIN_CHARACTERS,
} from '../../contracts/abstract.js';

/**
 * 摘要文本清洗与边界识别。
 *
 * 行为基线是 0.1.6 的 core.js（clean / extractAbstract），只做了两处收紧：
 * - 段落分隔保留为 `\n\n`，不再把整段压成一行（任务要求「保留段落」）；
 * - 结束边界词不再对中文加 `\b`（JS 的 `\b` 对 CJK 不成立，旧实现漏检「关键词/引言」）。
 */

const DOI_PATTERN = /^10\.\d{4,9}\/[^\s<>"\u0000-\u001f]+$/i;

/** 与 0.1.6 一致：去掉 https://doi.org/ 前缀与 `doi:` 前缀后再校验；无效返回 null。 */
export function normalizeDoi(value: unknown): string | null {
  let text = String(value ?? '')
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi\s*:\s*/i, '');
  try {
    text = decodeURIComponent(text);
  } catch {
    // 保留原值，交给下面的格式校验决定
  }
  return DOI_PATTERN.test(text) ? text.toLowerCase() : null;
}

/** 两个 DOI 是否指向同一篇文献；任一缺失都返回 false（缺失不等于匹配）。 */
export function doisMatch(left: unknown, right: unknown): boolean {
  const a = normalizeDoi(left);
  const b = normalizeDoi(right);
  return a !== null && b !== null && a === b;
}

const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  times: '×',
  deg: '°',
  micro: 'µ',
};

function codePoint(value: number): string {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) return '';
  try {
    return String.fromCodePoint(value);
  } catch {
    return '';
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => codePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, dec: string) => codePoint(Number.parseInt(dec, 10)))
    .replace(/&([a-z][a-z0-9]*);/gi, (match, name: string) => ENTITY_MAP[name.toLowerCase()] ?? match);
}

/** JATS / HTML → 纯文本；块级结束保留为段落分隔，行内标签替换为空格。 */
export function cleanMarkup(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  if (!raw.trim()) return '';
  return decodeEntities(
    raw
      .replace(/<\/(?:jats:)?(?:p|title|sec|div|abstract|abstract-sec)>/gi, '\n\n')
      .replace(/<(?:jats:)?(?:br|break)\b[^>]*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 单行化：用于与标题、国名比较，不用于保存摘要。 */
export function collapseWhitespace(value: unknown): string {
  return cleanMarkup(value).replace(/\s+/g, ' ').trim();
}

export type PdfAbstractExtraction =
  | { status: 'extracted'; text: string; characters: number }
  | { status: 'no_heading' }
  | { status: 'ambiguous_boundary' }
  | { status: 'out_of_range'; characters: number };

const ABSTRACT_START = /(?:^|\n)[ \t]*(?:abstract|摘\s*要)[ \t]*[:：.\-–]?[ \t]*/i;

const ABSTRACT_END = new RegExp(
  [
    '(?:\\n[ \\t]*(?:key\\s*words?|index\\s*terms)\\b)',
    '(?:\\n[ \\t]*(?:关键词|关\\s*键\\s*词|引言|绪论))',
    '(?:\\n[ \\t]*(?:1[.、]?[ \\t]*)?introduction\\b)',
    '(?:\\n[ \\t]*1[.、][ \\t]*)',
  ].join('|'),
  'i',
);

/**
 * 从首页文本提取摘要。
 *
 * - 找不到「Abstract / 摘要」标题：`no_heading`；
 * - 找到起点但找不到结束边界：`ambiguous_boundary`，**不返回任何正文**，
 *   避免把任意正文截成摘要（0.1.6 在同一情形下返回空串）；
 * - 长度落在 PDF_ABSTRACT_MIN/MAX 之外：`out_of_range`。
 */
export function extractPdfAbstract(text: unknown): PdfAbstractExtraction {
  const raw = String(text ?? '').replace(/\r/g, '');
  if (!raw.trim()) return { status: 'no_heading' };
  const start = ABSTRACT_START.exec(raw);
  if (!start) return { status: 'no_heading' };
  const body = raw.slice(start.index + start[0].length);
  const end = ABSTRACT_END.exec(body);
  if (!end) return { status: 'ambiguous_boundary' };
  const cleaned = cleanMarkup(body.slice(0, end.index)).replace(/\n+/g, ' ').trim();
  if (
    cleaned.length < PDF_ABSTRACT_MIN_CHARACTERS ||
    cleaned.length > PDF_ABSTRACT_MAX_CHARACTERS
  ) {
    return { status: 'out_of_range', characters: cleaned.length };
  }
  return { status: 'extracted', text: cleaned, characters: cleaned.length };
}

/** 网页/接口返回的摘要最小长度沿用契约的 MIN_ABSTRACT_CHARACTERS。 */
