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
