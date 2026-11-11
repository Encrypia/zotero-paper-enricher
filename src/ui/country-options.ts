import { formatCountryLabel } from '../contracts/affiliation.js';

/**
 * 「国家」下拉框的选项。
 *
 * 显示名一律由 `Intl.DisplayNames` 生成，不内置国名表（与契约一致）；
 * 代码表用**完整 ISO 3166-1 alpha-2**，这样空输入时能列出所有国家。
 */
export const CUSTOM_COUNTRY_SELECTION = '__custom__';

/** 完整 ISO 3166-1 alpha-2 代码表（249 个），按字母顺序便于二分/查找。 */
const COMMON_COUNTRY_CODES = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ',
  'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS', 'BT', 'BV', 'BW', 'BY', 'BZ',
  'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN', 'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ',
  'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ',
  'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET',
  'FI', 'FJ', 'FK', 'FM', 'FO', 'FR',
  'GA', 'GB', 'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY',
  'HK', 'HM', 'HN', 'HR', 'HT', 'HU',
  'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS', 'IT',
  'JE', 'JM', 'JO', 'JP',
  'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ',
  'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY',
  'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK', 'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ',
  'NA', 'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ',
  'OM',
  'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY',
  'QA',
  'RE', 'RO', 'RS', 'RU', 'RW',
  'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SY', 'SZ',
  'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW', 'TZ',
  'UA', 'UG', 'UM', 'US', 'UY', 'UZ',
  'VA', 'VC', 'VE', 'VG', 'VI', 'VN', 'VU',
  'WF', 'WS',
  'YE', 'YT',
  'ZA', 'ZM', 'ZW',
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

/** 下拉里的国家选项：代码 + `中文名（代码）`；Intl 不可用时退回代码本身。 */
export function commonCountryOptions(locale = 'zh-CN'): CountryOption[] {
  return COMMON_COUNTRY_CODES.map(code => ({ code, label: formatCountryLabel(code, null, locale) }));
}

/**
 * 全部国家选项：输入框为空时展开用。
 *
 * 目录已带缓存，`label` 只生成一次，反复展开不会重复调用 `Intl.DisplayNames`。
 */
export function allCountryOptions(): CountryOption[] {
  return catalog().map(item => ({ code: item.code, label: item.label }));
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
