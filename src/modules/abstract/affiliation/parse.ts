import { collapseWhitespace } from '../text.js';
import { detectCountry } from '../country.js';

/**
 * 从来源地址串解析机构名。
 *
 * 各来源给的都只是一行地址（Crossref name、PubMed Affiliation、OpenAlex raw string），
 * 没有结构化字段，因此这里按逗号分段并优先取含 "University / Institute / …" 的段。
 * 结果只是候选，写入前由用户确认，解析方式记在 provenance.note。
 */

const INSTITUTION_PATTERN =
  /(universit|institut|college|laborator|\blabs?\b|academy|school|polytechnic|hospital|medical cent|research cent|cent(?:er|re)|foundation|consortium|corporation|\bcorp\b|\binc\b|\bltd\b|company|bureau|agency|clinic|klinik|faculty of|department of|department|dept\.?)/i;

const STRONG_PATTERN =
  /(universit|institut|college|laborator|\blabs?\b|academy|school|polytechnic|hospital|medical cent|research cent|cent(?:er|re)|foundation|consortium|corporation|\bcorp\b|\binc\b|\bltd\b|company|bureau|agency|clinic|klinik)/i;

const DEPARTMENT_PATTERN = /(department|\bdept\.?\b|faculty|division|unit|group|program|graduate)/i;

function scoreSegment(segment: string): number {
  const strong = STRONG_PATTERN.test(segment);
  const department = DEPARTMENT_PATTERN.test(segment);
  if (strong && !department) return 3;
  if (strong) return 2;
  if (department) return 1;
  return 0;
}

export function stripAffiliationNoise(value: string): string {
  return collapseWhitespace(value)
    .replace(/[\w.+-]+@[\w.-]+/g, ' ')
    .replace(/^[\s\d*†‡§¶#]+/, '')
    .replace(/\s*(?:,|;)\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface ParsedInstitution {
  institutionName: string;
  countryCode: string | null;
  countryName: string | null;
}

/** 解析单条地址串；无法识别机构关键词时退回第一个非国名分段。 */
export function parseAffiliation(raw: string | null | undefined): ParsedInstitution | null {
  const cleaned = stripAffiliationNoise(String(raw ?? ''));
  if (!cleaned) return null;
  const country = detectCountry(cleaned);
  const segments = cleaned
    .split(',')
    .map((segment) => stripAffiliationNoise(segment))
    .filter(Boolean);
  const candidateSegments = segments.length ? segments : [cleaned];
  const last = candidateSegments[candidateSegments.length - 1];
  const withoutCountry = candidateSegments.filter((segment, index) => {
    if (index !== candidateSegments.length - 1 || !last) return true;
    return detectCountry(segment).code === null;
  });
  const pool = withoutCountry.length ? withoutCountry : candidateSegments;

  let best = pool[0] ?? cleaned;
  let bestScore = scoreSegment(best);
  for (const segment of pool.slice(1)) {
    const score = scoreSegment(segment);
    if (score > bestScore) {
      best = segment;
      bestScore = score;
    }
  }
  if (bestScore === 0) best = pool[0] ?? cleaned;
  return {
    institutionName: best.replace(/^the\s+/i, '').trim(),
    countryCode: country.code,
    countryName: country.name,
  };
}

const SKIP_LINE = /^(abstract|摘要|keywords?|关键词|introduction|引言|doi\b|received\b|accepted\b|published\b|copyright|©|licen[cs]e|www\.|https?:)/i;

/**
 * PDF 首页的机构行：只看含机构关键词、且不是摘要/关键词/版权行的文本行。
 * 上标编号与邮箱会被去掉；一行里有多个机构时按 `;` 与 `·` 拆分。
 */
export function institutionsFromPdfFirstPage(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = stripAffiliationNoise(rawLine);
    if (line.length < 8 || line.length > 500) continue;
    if (SKIP_LINE.test(line)) continue;
    if (!INSTITUTION_PATTERN.test(line)) continue;
    for (const part of line.split(/[;；]|·/)) {
      const candidate = stripAffiliationNoise(part);
      if (!candidate || candidate.length < 6) continue;
      if (!STRONG_PATTERN.test(candidate)) continue;
      const key = candidate.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(candidate);
    }
  }
  return found;
}
