/**
 * 关键词文本归一化与匹配。
 *
 * 只做确定性归一（全角→半角、大小写、空白、外围标点），
 * 不做词干化、不做相似度比较：相似的名字是否合并只能由显式别名表决定。
 */

/** NFKC 处理全角字母与全角空格；随后统一小写、压缩空白、去掉外围标点。 */
export function normalizeTerm(term: string | null | undefined): string {
  if (term === null || term === undefined) return '';
  return String(term)
    .normalize('NFKC')
    .replace(/[\u200b-\u200d\ufeff]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase()
    .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '');
}

const KANA = /[\u3040-\u30ff]/u;
const HANGUL = /[\uac00-\ud7af\u1100-\u11ff]/u;
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
const LATIN = /[A-Za-z\u00c0-\u024f]/u;

/** 语言标签使用 BCP-47 主语言子标签；无法判断时为 null。 */
export function detectLanguage(term: string | null | undefined): string | null {
  const text = String(term ?? '');
  if (KANA.test(text)) return 'ja';
  if (HANGUL.test(text)) return 'ko';
  if (HAN.test(text)) return 'zh';
  if (LATIN.test(text)) return 'en';
  return null;
}

/** 作者关键词常见分隔符：分号、顿号、逗号、竖线。 */
export function splitKeywordList(value: string | null | undefined): string[] {
  if (!value) return [];
  return String(value)
    .split(/[;；、,，|]/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** 命中次数；用于文本检索时给出可复核的依据。 */
export function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

const LATIN_QUERY = /^[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}\s\-_.]*$/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * 文本检索的命中次数。
 *
 * 拉丁字母查询要求词边界，避免 `bert` 命中 `roberta`；
 * 中文等无词边界的查询按子串计数。
 */
export function countTermMatches(haystack: string, needle: string): number {
  if (!needle) return 0;
  if (!LATIN_QUERY.test(needle)) return countOccurrences(haystack, needle);
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    const before = index === 0 ? '' : haystack[index - 1] ?? '';
    const after = haystack[index + needle.length] ?? '';
    if (!WORD_CHAR.test(before) && !WORD_CHAR.test(after)) count += 1;
    index = haystack.indexOf(needle, index + 1);
  }
  return count;
}

export const PLUGIN_TAG_PREFIX = 'pe/';

/** 插件写入的标签统一带命名空间前缀，作者关键词收集时必须排除。 */
export function isPluginTag(tag: string | null | undefined): boolean {
  return String(tag ?? '').trim().toLowerCase().startsWith(PLUGIN_TAG_PREFIX);
}

export function stripPluginTagPrefix(tag: string): string {
  const text = String(tag ?? '').trim();
  return isPluginTag(text) ? text.slice(PLUGIN_TAG_PREFIX.length) : text;
}

/** 按归一后的词去重，保留首次出现的写法与顺序。 */
export function uniqueByNormalized(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const term of terms) {
    const normalized = normalizeTerm(term);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(term.trim());
  }
  return result;
}
