/**
 * 从来源文本识别国家。
 *
 * 不内置国名表：只用 ISO 3166-1 alpha-2 代码清单，通过 `Intl.DisplayNames` 生成英文国名反查，
 * 与契约「国家显示用 Intl.DisplayNames，不内置国名表」保持一致。
 * 少量常见缩写（USA / UK / PRC 等）单独列，因为它们不是官方国名。
 */

const ISO_ALPHA2_CODES =
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
  'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG ' +
  'UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW';

const COUNTRY_ALIASES: Record<string, string> = {
  usa: 'US',
  'u.s.a': 'US',
  'u.s.a.': 'US',
  us: 'US',
  'united states of america': 'US',
  america: 'US',
  uk: 'GB',
  'u.k': 'GB',
  'u.k.': 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  'northern ireland': 'GB',
  britain: 'GB',
  'great britain': 'GB',
  prc: 'CN',
  'p.r. china': 'CN',
  'p.r.china': 'CN',
  'pr china': 'CN',
  'mainland china': 'CN',
  'peoples republic of china': 'CN',
  "people's republic of china": 'CN',
  'hong kong': 'HK',
  'hong kong sar': 'HK',
  macau: 'MO',
  macao: 'MO',
  'south korea': 'KR',
  'republic of korea': 'KR',
  'north korea': 'KP',
  'south africa': 'ZA',
  'new zealand': 'NZ',
  'the netherlands': 'NL',
  holland: 'NL',
  uae: 'AE',
  'u.a.e': 'AE',
  'u.a.e.': 'AE',
  'united arab emirates': 'AE',
  'czech republic': 'CZ',
  turkey: 'TR',
  vietnam: 'VN',
  'viet nam': 'VN',
  russia: 'RU',
  'russian federation': 'RU',
  iran: 'IR',
  'islamic republic of iran': 'IR',
  syria: 'SY',
  bolivia: 'BO',
  tanzania: 'TZ',
  moldova: 'MD',
  laos: 'LA',
  brunei: 'BN',
  venezuela: 'VE',
  taiwan: 'TW',
  'taiwan, china': 'TW',
  'republic of china': 'TW',
};

export interface DetectedCountry {
  code: string | null;
  /** 英文国名（规范写法）；无法识别时为 null。 */
  name: string | null;
}

const UNKNOWN: DetectedCountry = { code: null, name: null };

let englishIndex: Map<string, string> | null = null;

function buildEnglishIndex(): Map<string, string> {
  if (englishIndex) return englishIndex;
  const index = new Map<string, string>();
  let display: Intl.DisplayNames | null = null;
  try {
    display = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    display = null;
  }
  for (const code of ISO_ALPHA2_CODES.split(' ')) {
    let name: string | undefined;
    try {
      name = display?.of(code);
    } catch {
      name = undefined;
    }
    if (name && name.toLowerCase() !== code.toLowerCase()) index.set(name.toLowerCase(), code);
  }
  for (const [alias, code] of Object.entries(COUNTRY_ALIASES)) index.set(alias, code);
  englishIndex = index;
  return index;
}

/** 规范英文国名；Intl 不可用时回退到代码本身。 */
export function englishCountryName(code: string): string | null {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase());
    return name && name !== code.toUpperCase() ? name : null;
  } catch {
    return null;
  }
}

function normalizeSegment(segment: string): string {
  return segment
    .toLowerCase()
    .replace(/[.\u3002]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 识别国家：优先看走地址串的最后一段（题录惯例是国家在末尾），再全串匹配。
 * 只做整段相等或整词匹配，避免 "Georgia" 之类地名误判；
 * 同时出现「Hong Kong, China」时取更具体的地区（最长匹配优先）。
 */
export function detectCountry(rawText: string | null | undefined): DetectedCountry {
  const text = String(rawText ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return UNKNOWN;
  const index = buildEnglishIndex();
  const segments = text
    .split(/[,;，；]/)
    .map((segment) => normalizeSegment(segment))
    .filter(Boolean);

  let bestSegmentMatch: { alias: string; code: string } | null = null;
  for (const segment of segments) {
    const code = index.get(segment);
    if (!code) continue;
    if (!bestSegmentMatch || segment.length > bestSegmentMatch.alias.length) {
      bestSegmentMatch = { alias: segment, code };
    }
  }
  if (bestSegmentMatch) {
    return { code: bestSegmentMatch.code, name: englishCountryName(bestSegmentMatch.code) };
  }

  const haystack = ` ${normalizeSegment(text)} `;
  let best: { alias: string; code: string } | null = null;
  for (const [alias, code] of index) {
    if (alias.length < 2) continue;
    if (haystack.includes(` ${alias} `) || haystack.includes(` ${alias},`) || haystack.includes(` ${alias}.`)) {
      if (!best || alias.length > best.alias.length) best = { alias, code };
    }
  }
  if (best) return { code: best.code, name: englishCountryName(best.code) };
  return UNKNOWN;
}

export const COUNTRY_CODE_LIST: readonly string[] = ISO_ALPHA2_CODES.split(' ');
