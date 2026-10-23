/** 文本归一化工具：题名、作者与年份的本地比较都用这里的规则，避免各写一套。 */

/** 题名归一化：NFKD 去音符、小写、非字母数字折叠为空格。中英文都适用。 */
export function normalizeTitle(value: string | null | undefined): string {
  if (!value) return '';
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const DATE_YEAR = /(1[6-9]\d{2}|20\d{2}|21\d{2})/;

/** 从 Zotero date 字段提取年份；无法确定时返回 null，绝不默认当前年份。 */
export function parseYear(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = DATE_YEAR.exec(String(value));
  if (!match) return null;
  const year = Number(match[1]);
  return Number.isFinite(year) ? year : null;
}

/**
 * 作者族名 token。
 *
 * `Family, Given` 取逗号前的部分；`Given Family` 取最后一个词；
 * 中文等无空格姓名整体作为一个 token。用于判断是否有作者重合。
 */
export function authorTokens(authors: readonly string[]): string[] {
  const tokens: string[] = [];
  for (const author of authors) {
    const raw = String(author);
    const familyPart = raw.includes(',') ? raw.split(',')[0] ?? '' : raw.split(/\s+/).pop() ?? '';
    const normalized = normalizeTitle(familyPart);
    if (normalized && !tokens.includes(normalized)) tokens.push(normalized);
  }
  return tokens;
}

export function cleanText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed : null;
}
