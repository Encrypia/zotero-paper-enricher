import type { EvidenceLocator } from '../../contracts/evidence.js';
import type { TextFragment } from '../../contracts/fulltext.js';

/**
 * 文本片段与定位。
 *
 * 不解析 PDF 页对象，所以 page 一律为 null（禁止编造页码）；
 * 用章节标题（Abstract/Introduction/…）与字符区间定位，片段 id 由序号生成。
 */
export interface FragmentOptions {
  maxFragments: number;
  fragmentSize: number;
}

export interface FragmentedText {
  fragments: TextFragment[];
  /** 规范化后的全文字符数（截断前）。 */
  characterCount: number;
  truncated: boolean;
}

const DEFAULT_FRAGMENT_OPTIONS: FragmentOptions = { maxFragments: 40, fragmentSize: 1200 };
const MAX_HEADING_LENGTH = 60;

const HEADING_CANONICAL: readonly (readonly [RegExp, string])[] = [
  [/^abstract$/, 'Abstract'],
  [/^(introduction|background|related works?)$/, 'Introduction'],
  [/^(materials? and methods?|methods?|methodology)$/, 'Methods'],
  [/^results?$/, 'Results'],
  [/^(discussion|conclusions?|concluding remarks)$/, 'Discussion'],
  [/^(references?|bibliography)$/, 'References'],
  [/^acknowledge?ments?$/, 'Acknowledgements'],
  [/^(supplementary|appendix|appendices)$/, 'Appendix'],
];

/** 规范化换行与空白，避免 PDF 抽取出的碎片换行影响分片。 */
export function normalizeExtractedText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 识别章节标题行；只有明确的短标题行才返回，避免把正文句子当成章节。 */
export function detectSectionTitle(line: string): string | null {
  const cleaned = line
    .replace(/^\s*#{1,6}\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length > MAX_HEADING_LENGTH) return null;
  if (/[.。;；:：]$/.test(cleaned)) return null;

  const withoutNumber = cleaned.replace(/^\d+(?:\.\d+)*\.?\s*/, '');
  const wordMatch = /^([A-Za-z][A-Za-z\s&-]{2,40})$/.exec(withoutNumber);
  if (!wordMatch || !wordMatch[1]) return null;

  const normalized = wordMatch[1].trim().toLowerCase().replace(/\s+/g, ' ');
  for (const [pattern, canonical] of HEADING_CANONICAL) {
    if (pattern.test(normalized)) return canonical;
  }
  return null;
}

/** 记录每个标题在正文中的位置，供片段定位取最近的标题。 */
function findSectionAnchors(text: string): { start: number; section: string | null }[] {
  const anchors: { start: number; section: string | null }[] = [{ start: 0, section: null }];
  let offset = 0;
  for (const line of text.split('\n')) {
    const section = detectSectionTitle(line);
    if (section) anchors.push({ start: offset, section });
    offset += line.length + 1;
  }
  return anchors;
}

function sectionAt(anchors: readonly { start: number; section: string | null }[], position: number): string | null {
  let current: string | null = null;
  for (const anchor of anchors) {
    if (anchor.start > position) break;
    current = anchor.section;
  }
  return current;
}

/** 在窗口末尾向最近的空白处回退，避免把单词切成两半。 */
function preferredEnd(text: string, start: number, limit: number): number {
  if (limit >= text.length) return text.length;
  const minEnd = Math.min(start + Math.max(1, Math.floor((limit - start) * 0.6)), limit);
  for (let index = limit; index > minEnd; index -= 1) {
    const char = text[index - 1] ?? '';
    if (char === ' ' || char === '\n' || char === '\t') return index;
  }
  return limit;
}

export function fragmentText(text: string, options: FragmentOptions = DEFAULT_FRAGMENT_OPTIONS): FragmentedText {
  const normalized = normalizeExtractedText(text);
  const characterCount = normalized.length;
  if (!normalized) return { fragments: [], characterCount: 0, truncated: false };

  const size = Math.max(20, Math.floor(options.fragmentSize));
  const maxFragments = Math.max(1, Math.floor(options.maxFragments));
  const anchors = findSectionAnchors(normalized);
  const fragments: TextFragment[] = [];
  let cursor = 0;

  while (cursor < normalized.length && fragments.length < maxFragments) {
    const end = preferredEnd(normalized, cursor, Math.min(cursor + size, normalized.length));
    const raw = normalized.slice(cursor, end);
    const leading = raw.length - raw.trimStart().length;
    const trailing = raw.length - raw.trimEnd().length;
    const charStart = cursor + leading;
    const charEnd = Math.max(charStart, end - trailing);
    const body = normalized.slice(charStart, charEnd);
    if (body) {
      const fragmentId = `f${fragments.length + 1}`;
      const locator: EvidenceLocator = {
        kind: 'fragment',
        page: null,
        section: sectionAt(anchors, charStart),
        fragmentId,
        field: null,
        charStart,
        charEnd,
      };
      fragments.push({ fragmentId, text: body, locator });
    }
    cursor = end;
  }

  const consumedEnd = fragments.length > 0 ? (fragments[fragments.length - 1]?.locator.charEnd ?? 0) : 0;
  return { fragments, characterCount, truncated: consumedEnd < normalized.length };
}
