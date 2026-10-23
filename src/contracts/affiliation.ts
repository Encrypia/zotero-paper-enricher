import type { Evidence } from './evidence.js';
import type { Provenance } from './provenance.js';
import type { ProviderAttempt, ProviderResult } from './results.js';
import type { WorkIdentity } from './identity.js';

/**
 * 机构与国家。
 *
 * 语义：机构是论文上标注的发表单位，可能有多位作者、多个机构、多个国家。
 * 因此一篇文章的机构是一个集合，不是单值；国家与机构成对出现。
 *
 * 展示约定（与用户确认）：
 * - 机构列表全部去重列出；
 * - 国家显示为 `美国（US）`，本地化名称由 Intl.DisplayNames 生成，不内置国名表；
 * - 机构与国家是两个独立字段，各自可开关、各自按来源优先级取值。
 */
export interface AffiliationRecord {
  institutionName: string;
  /** OpenAlex 提供的 ROR id；其他来源缺失为 null。 */
  rorId: string | null;
  /** ISO 3166-1 alpha-2；未知为 null。 */
  countryCode: string | null;
  /** 来源给出的英文国名（如 'United States'）；未知为 null。 */
  countryName: string | null;
  /** 原始机构字符串，保留以便复核。 */
  rawText: string | null;
  /** 是否对应通讯作者；未知为 null。 */
  isCorresponding: boolean | null;
  provenance: Provenance;
}

export interface WorkAffiliation {
  institutions: AffiliationRecord[];
  countries: string[];
  evidence: Evidence[];
  /** 用户手动修改过则为 true，重新抓取不得静默覆盖。 */
  manualEdited: boolean;
  /** v1.1.1：本次结果的来源；手动编辑时为手动编辑来源。 */
  provenance?: Provenance | null;
}

export type AffiliationResult = ProviderResult<WorkAffiliation>;

export function createWorkAffiliation(patch: Partial<WorkAffiliation> = {}): WorkAffiliation {
  return {
    institutions: patch.institutions ?? [],
    countries: patch.countries ?? [],
    evidence: patch.evidence ?? [],
    manualEdited: patch.manualEdited ?? false,
  };
}

/** 按机构名 + 国家去重，保留首次出现的记录（来源顺序即优先级）。 */
export function dedupeAffiliations(records: readonly AffiliationRecord[]): AffiliationRecord[] {
  const seen = new Set<string>();
  const result: AffiliationRecord[] = [];
  for (const record of records) {
    const key = `${record.institutionName.trim().toLowerCase()}|${record.countryCode ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(record);
  }
  return result;
}

const COUNTRY_FORMATTERS = new Map<string, Intl.DisplayNames | null>();

function displayNames(locale: string): Intl.DisplayNames | null {
  if (COUNTRY_FORMATTERS.has(locale)) return COUNTRY_FORMATTERS.get(locale) ?? null;
  let formatter: Intl.DisplayNames | null = null;
  try {
    formatter = new Intl.DisplayNames([locale], { type: 'region' });
  } catch {
    formatter = null;
  }
  COUNTRY_FORMATTERS.set(locale, formatter);
  return formatter;
}

/**
 * 国家显示：`美国（US）`。
 * 无代码时回退到来源国名，再无则显示"未知"（不显示 —，因为这不是"查过但没有"）。
 */
export function formatCountryLabel(
  countryCode: string | null,
  countryName: string | null = null,
  locale = 'zh-CN',
): string {
  if (countryCode) {
    const formatter = displayNames(locale);
    const localized = formatter?.of(countryCode.toUpperCase()) ?? null;
    if (localized && localized !== countryCode.toUpperCase()) return `${localized}（${countryCode.toUpperCase()}）`;
    return countryCode.toUpperCase();
  }
  return countryName?.trim() || '未知';
}

/** 机构行显示：`Oak Ridge National Laboratory（美国（US））` 或仅机构名。 */
export function formatInstitutionLabel(record: AffiliationRecord, locale = 'zh-CN'): string {
  const country = formatCountryLabel(record.countryCode, record.countryName, locale);
  if (country === '未知') return record.institutionName;
  return `${record.institutionName}（${country}）`;
}

export interface AffiliationFetchSummary {
  identity: WorkIdentity;
  affiliation: WorkAffiliation;
  attempts: ProviderAttempt[];
  /** 部分来源失败但拿到了机构时为 true。 */
  partial: boolean;
  note: string | null;
}
