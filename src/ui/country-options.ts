import { formatCountryLabel } from '../contracts/affiliation.js';

/**
 * 「国家」下拉框的选项。
 *
 * 只在界面层维护一份**常见国家**代码表：显示名一律由 `Intl.DisplayNames` 生成，
 * 不内置国名表（与契约一致）。下拉里没有的国家走「自定义…」，由用户手填名称，
 * 保存后仍然可以被再次修改。
 */
export const CUSTOM_COUNTRY_SELECTION = '__custom__';

/** 常见国家/地区（ISO 3166-1 alpha-2），按地区大致排列，便于查找。 */
const COMMON_COUNTRY_CODES = [
  // 中国与东亚
  'CN', 'HK', 'TW', 'MO', 'JP', 'KR', 'KP', 'MN',
  // 东南亚与南亚
  'SG', 'MY', 'TH', 'VN', 'ID', 'PH', 'IN', 'PK', 'BD', 'LK', 'NP',
  // 西亚与中亚
  'AE', 'SA', 'IL', 'TR', 'IR', 'IQ', 'QA', 'KW', 'KZ',
  // 欧洲
  'GB', 'IE', 'DE', 'FR', 'IT', 'ES', 'PT', 'NL', 'BE', 'LU', 'CH', 'AT',
  'SE', 'NO', 'DK', 'FI', 'IS', 'PL', 'CZ', 'SK', 'HU', 'RO', 'BG', 'GR',
  'HR', 'SI', 'RS', 'UA', 'RU', 'EE', 'LV', 'LT',
  // 美洲
  'US', 'CA', 'MX', 'BR', 'AR', 'CL', 'CO', 'PE', 'UY', 'VE',
  // 大洋洲与非洲
  'AU', 'NZ', 'ZA', 'EG', 'NG', 'KE', 'MA', 'TN', 'ET', 'GH',
];

/**
 * 常见国家代码（归一化后的大写两位代码）。
 *
 * 用于判断一行是「下拉能表示的代码」还是「用户自己的名称」。
 */
const COMMON_CODES: ReadonlySet<string> = new Set(COMMON_COUNTRY_CODES);

export interface CountryOption {
  code: string;
  label: string;
}

/** 下拉里的常见国家选项：代码 + `中文名（代码）`；Intl 不可用时退回代码本身。 */
export function commonCountryOptions(locale = 'zh-CN'): CountryOption[] {
  return COMMON_COUNTRY_CODES.map(code => ({ code, label: formatCountryLabel(code, null, locale) }));
}

interface IndexedCountry extends CountryOption {
  /** 不含代码的中文名，小写。 */
  zh: string;
  /** 不含代码的英文名，小写。 */
  en: string;
}

let indexed: IndexedCountry[] | null = null;

function catalog(): IndexedCountry[] {
  if (indexed) return indexed;
  indexed = COMMON_COUNTRY_CODES.map((code) => {
    const label = formatCountryLabel(code, null, 'zh-CN');
    const english = formatCountryLabel(code, null, 'en');
    const bare = (value: string) => value.replace(/（[^）]*）\s*$/, '').trim().toLowerCase();
    return { code, label, zh: bare(label), en: bare(english) };
  });
  return indexed;
}

/**
 * 按输入内容查国家：支持中文名、英文名与两位代码。
 *
 * 例：`德` → 德国；`germ` → 德国；`DE` → 德国。完全匹配排在前面，其次前缀，再次包含。
 */
export function searchCountries(query: string, limit = 8): CountryOption[] {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  const scored: Array<{ score: number; item: IndexedCountry }> = [];
  for (const item of catalog()) {
    const code = item.code.toLowerCase();
    const score =
      code === text || item.zh === text || item.en === text ? 0
        : item.zh.startsWith(text) || item.en.startsWith(text) ? 1
          : item.zh.includes(text) || item.en.includes(text) ? 2
            : code.startsWith(text) ? 3
              : -1;
    if (score >= 0) scored.push({ score, item });
  }
  return scored
    .sort((left, right) => left.score - right.score || left.item.code.localeCompare(right.item.code))
    .slice(0, Math.max(1, limit))
    .map(({ item }) => ({ code: item.code, label: item.label }));
}

/**
 * 把输入框里的文字变成「代码」或「自定义名称」。
 *
 * - `德国`、`德国（DE）`、`DE`、`germany` → 代码 `DE`；
 * - 其它非空文字 → 自定义名称，原样保留（这样下拉里没有的国家仍然能自己填）。
 */
export function resolveCountryText(text: string): { code: string; name: string } {
  const raw = text.trim();
  if (!raw) return { code: '', name: '' };
  const bracketed = /[（(]\s*([A-Za-z]{2})\s*[)）]\s*$/.exec(raw);
  if (bracketed) return { code: bracketed[1]!.toUpperCase(), name: '' };
  if (/^[A-Za-z]{2}$/.test(raw)) return { code: raw.toUpperCase(), name: '' };
  const lowered = raw.toLowerCase();
  const exact = catalog().find(item => item.zh === lowered || item.en === lowered);
  if (exact) return { code: exact.code, name: '' };
  const first = searchCountries(raw, 1)[0];
  if (first) return { code: first.code, name: '' };
  return { code: '', name: raw };
}

export function isCommonCountryCode(value: string): boolean {
  return COMMON_CODES.has(value.trim().toUpperCase());
}

export interface CountryRowValue {
  /** 归一化后的大写两位代码；空白表示不是代码。 */
  code: string;
  /** 自定义名称（与 code 互斥）。 */
  name: string;
  /** 下拉框当前应选中的值：代码、`CUSTOM_COUNTRY_SELECTION` 或空串。 */
  selection: string;
  /** 供只读列显示的 `中文名（代码）` / 自定义名称。 */
  label: string;
}

/**
 * 把一行里的「代码 / 名称」翻译成下拉框能表示的状态。
 *
 * `forceCustom` 表示用户刚在下拉里选了「自定义…」但还没填：此时即使名称为空，
 * 也要保持自定义输入框可见，否则用户点了没反应。
 */
export function countryRowValue(
  countryCode: string | null | undefined,
  countryName: string | null | undefined,
  forceCustom = false,
  locale = 'zh-CN',
): CountryRowValue {
  const rawCode = (countryCode ?? '').trim().toUpperCase();
  const code = /^[A-Z]{2}$/.test(rawCode) ? rawCode : '';
  const name = (countryName ?? '').trim();
  const label = formatCountryLabel(code || null, name || null, locale);
  if (code) return { code, name: '', selection: code, label };
  if (name || forceCustom) return { code: '', name, selection: CUSTOM_COUNTRY_SELECTION, label };
  return { code: '', name: '', selection: '', label };
}
