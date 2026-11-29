/**
 * 文献身份。
 *
 * 硬性要求：
 * - 跨设备唯一键是 libraryId + itemKey，禁止使用 Zotero 的 itemID；
 * - 期刊以 ISSN / ISSN-L 为优先身份，题名与别名只作辅助；
 * - 仅题名匹配不得自动写入：必须结合作者与年份并给出置信度。
 */
export type IdentityField =
  | 'zotero_item'
  | 'doi'
  | 'pmid'
  | 'arxiv'
  | 'openalex'
  | 'semantic_scholar'
  | 'issn'
  | 'title_author_year';

/** 强标识符：命中其一即可认为条目身份明确。 */
export const STRONG_IDENTITY_FIELDS: readonly IdentityField[] = [
  'doi',
  'pmid',
  'arxiv',
  'openalex',
  'semantic_scholar',
];

/** 自动写入所需的最低置信度。 */
export const AUTO_WRITE_CONFIDENCE = 0.9;

/** 仅题名匹配时的置信度上限；此类结果必须进入人工复核。 */
export const TITLE_ONLY_CONFIDENCE_CEILING = 0.5;

export interface ItemRef {
  /** Zotero libraryID。 */
  libraryId: number;
  /** Zotero item key（条目键，跨设备稳定）。 */
  itemKey: string;
}

export interface CollectionRef {
  libraryId: number;
  collectionKey: string;
}

export interface JournalIdentity {
  issn: string | null;
  issnL: string | null;
  title: string | null;
  /** 期刊名别名，仅用于匹配辅助。 */
  aliases: string[];
}

export interface WorkIdentity {
  /** 对应库内条目；来自外部来源（引文、推荐候选）时为 null。 */
  item: ItemRef | null;
  doi: string | null;
  pmid: string | null;
  arxivId: string | null;
  openAlexId: string | null;
  semanticScholarId: string | null;
  journal: JournalIdentity;
  title: string | null;
  authors: string[];
  year: number | null;
  /** 本次身份由哪些字段确定。 */
  matchedBy: IdentityField[];
  /** 0..1；仅题名匹配时不得超过 TITLE_ONLY_CONFIDENCE_CEILING。 */
  matchConfidence: number;
}

export function createJournalIdentity(patch: Partial<JournalIdentity> = {}): JournalIdentity {
  return {
    issn: patch.issn ?? null,
    issnL: patch.issnL ?? null,
    title: patch.title ?? null,
    aliases: patch.aliases ?? [],
  };
}

export function createWorkIdentity(patch: Partial<WorkIdentity> = {}): WorkIdentity {
  return {
    item: patch.item ?? null,
    doi: patch.doi ?? null,
    pmid: patch.pmid ?? null,
    arxivId: patch.arxivId ?? null,
    openAlexId: patch.openAlexId ?? null,
    semanticScholarId: patch.semanticScholarId ?? null,
    journal: patch.journal ?? createJournalIdentity(),
    title: patch.title ?? null,
    authors: patch.authors ?? [],
    year: patch.year ?? null,
    matchedBy: patch.matchedBy ?? [],
    matchConfidence: patch.matchConfidence ?? 0,
  };
}

/** 'libraryId/itemKey' 形式的稳定键；无库内条目时为 null。 */
export function itemRefKey(item: ItemRef | null): string | null {
  return item ? `${item.libraryId}/${item.itemKey}` : null;
}

export function collectionRefKey(collection: CollectionRef | null): string | null {
  return collection ? `${collection.libraryId}/${collection.collectionKey}` : null;
}

export function hasStrongIdentifier(identity: WorkIdentity): boolean {
  return identity.matchedBy.some((field) => STRONG_IDENTITY_FIELDS.includes(field));
}

/**
 * 是否允许在无人复核的情况下写入条目字段。
 * 仅有题名/作者年份匹配时必须由用户确认，因此这里返回 false。
 */
export function identityAllowsAutomaticWrite(identity: WorkIdentity): boolean {
  return hasStrongIdentifier(identity) && identity.matchConfidence >= AUTO_WRITE_CONFIDENCE;
}

/**
 * DOI 有效性判定（纯函数，UI 与 app 共用）。
 *
 * 目的：识别示例/测试 DOI 与明显测试条目，让补全在**发起任何外部请求之前**跳过。
 * 只做格式与众所周知示例前缀判断，不联网、不判断 DOI 是否已注册。
 */
export type DoiValidity = 'valid' | 'missing' | 'malformed' | 'placeholder';

export type IdentityIssueKind = 'placeholder' | 'malformed' | 'unresolvable';

export interface DoiAssessment {
  validity: DoiValidity;
  /** 规范化后的 DOI（小写、去 https://doi.org/ 前缀）；缺失时 null。 */
  normalized: string | null;
  /** 可直接展示的原因；valid 时为 null。 */
  reason: string | null;
}

/** DOI 手册与常见示例里使用、实际不指向真实文献的前缀。 */
const PLACEHOLDER_DOI_PREFIXES = ['10.1000/', '10.5555/', '10.0000/'];
/** 后缀里带这些词基本可判定为示例/测试 DOI（不含 example/sample，避免误伤真实文献）。 */
const PLACEHOLDER_DOI_TOKEN = /(?:^|[/._-])(?:test(?:ing)?|dummy|fake|placeholder|lorem|self-?test|zoterotest|demodoi)(?:[/._-]|$)/i;
/** 明显是自动化测试条目的题名。 */
const TEST_ITEM_TITLE = /(?:self[\s-]?test|api[\s-]?test|connector\s+api\s+self-test|test\s+(?:item|record|entry)|dummy\s+(?:item|record)|测试条目|测试文献|自测条目|样例条目|示例条目)/i;

export function normalizeDoiText(value: string | null | undefined): string | null {
  const raw = String(value ?? '')
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/\s+/g, '')
    .toLowerCase();
  return raw || null;
}

export function assessDoi(value: string | null | undefined): DoiAssessment {
  const normalized = normalizeDoiText(value);
  if (!normalized) return { validity: 'missing', normalized: null, reason: '条目没有 DOI' };
  if (!/^10\.\d{4,9}\/\S+$/.test(normalized)) {
    return { validity: 'malformed', normalized, reason: 'DOI 格式无效' };
  }
  if (PLACEHOLDER_DOI_PREFIXES.some(prefix => normalized.startsWith(prefix)) || PLACEHOLDER_DOI_TOKEN.test(normalized)) {
    return { validity: 'placeholder', normalized, reason: '示例/测试 DOI，不查询外部来源' };
  }
  return { validity: 'valid', normalized, reason: null };
}

/** 题名是否像自动化测试条目（仅用于补全跳过，不写入条目）。 */
export function looksLikeTestItem(title: string | null | undefined): boolean {
  return TEST_ITEM_TITLE.test(String(title ?? ''));
}

/**
 * 补全前判断条目是否应因 DOI/测试标识直接跳过（不发请求）。
 * 没有 DOI 的老条目不算无效：它们可能走题名/本地 PDF 通道。
 */
export function doiIssueOf(input: { doi?: string | null; title?: string | null }): IdentityIssueKind | null {
  const assessment = assessDoi(input.doi);
  if (assessment.validity === 'placeholder' || assessment.validity === 'malformed') return assessment.validity;
  if (!assessment.normalized && looksLikeTestItem(input.title)) return 'placeholder';
  return null;
}

export function identityIssueReason(issue: IdentityIssueKind): string {
  if (issue === 'placeholder') return 'DOI 为示例/测试标识（或题名像测试条目），已跳过补全，未查询外部来源';
  if (issue === 'malformed') return 'DOI 格式无效，已跳过补全，未查询外部来源；请修正 DOI 后重试';
  return '该 DOI 此前在所有来源均无记录（缓存），已跳过自动重试；可清除缓存后手动重查';
}
