import type { WorkIdentity } from '../../contracts/identity.js';
import { itemRefKey } from '../../contracts/identity.js';

/** DOI 归一：去掉解析前缀、统一小写。 */
export function normalizeDoi(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '');
  return trimmed || null;
}

/** OpenAlex 标识统一为 `W…` 形式。 */
export function normalizeOpenAlexId(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/(W\d+)$/i);
  return (match?.[1] ?? trimmed).toUpperCase();
}

/** 题名归一：NFKC + 小写 + 非字母数字折叠为单空格。 */
export function normalizeTitle(value: string | null): string {
  if (!value) return '';
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * 身份键优先级：DOI > PMID > arXiv > OpenAlex > Semantic Scholar > 库内条目 > 题名+年份。
 * 没有可用字段时返回 null（调用方按「无法去重的未知作品」处理）。
 */
export function workKey(identity: WorkIdentity): string | null {
  const doi = normalizeDoi(identity.doi);
  if (doi) return `doi:${doi}`;
  const pmid = identity.pmid?.trim().toLowerCase();
  if (pmid) return `pmid:${pmid}`;
  const arxiv = identity.arxivId?.trim().toLowerCase();
  if (arxiv) return `arxiv:${arxiv}`;
  const openAlex = normalizeOpenAlexId(identity.openAlexId);
  if (openAlex) return `openalex:${openAlex}`;
  const semanticScholar = identity.semanticScholarId?.trim().toLowerCase();
  if (semanticScholar) return `s2:${semanticScholar}`;
  const item = itemRefKey(identity.item);
  if (item) return `item:${item}`;
  const title = normalizeTitle(identity.title);
  if (title) return `title:${title}|${identity.year ?? ''}`;
  return null;
}

/** 与 `workKey` 相同，但永远返回一个字符串，用作 Map 键与去重键。 */
export function workKeyOrTitle(identity: WorkIdentity): string {
  const key = workKey(identity);
  if (key) return key;
  return `untitled:${normalizeTitle(identity.title)}|${identity.authors.join(',')}`;
}

/** 收藏夹内条目键；外部作品退回身份键。 */
export function relatedItemKey(identity: WorkIdentity): string {
  return identity.item?.itemKey ?? workKeyOrTitle(identity);
}

/** 两个身份是否指向同一作品：强标识符优先，其次条目键，最后题名 + 年份。 */
export function identitiesMatch(left: WorkIdentity, right: WorkIdentity): boolean {
  const leftDoi = normalizeDoi(left.doi);
  const rightDoi = normalizeDoi(right.doi);
  if (leftDoi && rightDoi) return leftDoi === rightDoi;
  if (left.pmid && right.pmid && left.pmid === right.pmid) return true;
  if (left.arxivId && right.arxivId && left.arxivId.toLowerCase() === right.arxivId.toLowerCase()) return true;
  const leftOpenAlex = normalizeOpenAlexId(left.openAlexId);
  const rightOpenAlex = normalizeOpenAlexId(right.openAlexId);
  if (leftOpenAlex && rightOpenAlex) return leftOpenAlex === rightOpenAlex;
  if (
    left.semanticScholarId &&
    right.semanticScholarId &&
    left.semanticScholarId === right.semanticScholarId
  ) {
    return true;
  }
  const leftItem = itemRefKey(left.item);
  const rightItem = itemRefKey(right.item);
  if (leftItem && rightItem) return leftItem === rightItem;
  const leftTitle = normalizeTitle(left.title);
  const rightTitle = normalizeTitle(right.title);
  if (!leftTitle || leftTitle !== rightTitle) return false;
  if (left.year !== null && right.year !== null) return left.year === right.year;
  return true;
}

function pickText(primary: string | null, secondary: string | null): string | null {
  if (primary && primary.trim()) return primary;
  if (secondary && secondary.trim()) return secondary;
  return primary ?? secondary;
}

function pickList(primary: readonly string[], secondary: readonly string[]): string[] {
  return primary.length ? [...primary] : [...secondary];
}

/**
 * 合并同一作品的两份身份描述：保留更完整的字段。
 * 用于把「只有 OpenAlex 标识」的边节点升级为「带 DOI + 年份 + 期刊」的身份。
 */
export function mergeWorkIdentity(primary: WorkIdentity, secondary: WorkIdentity): WorkIdentity {
  const primaryJournal = primary.journal;
  const secondaryJournal = secondary.journal;
  return {
    item: primary.item ?? secondary.item,
    doi: pickText(primary.doi, secondary.doi),
    pmid: pickText(primary.pmid, secondary.pmid),
    arxivId: pickText(primary.arxivId, secondary.arxivId),
    openAlexId: pickText(primary.openAlexId, secondary.openAlexId),
    semanticScholarId: pickText(primary.semanticScholarId, secondary.semanticScholarId),
    journal: {
      issn: pickText(primaryJournal.issn, secondaryJournal.issn),
      issnL: pickText(primaryJournal.issnL, secondaryJournal.issnL),
      title: pickText(primaryJournal.title, secondaryJournal.title),
      aliases: primaryJournal.aliases.length
        ? [...primaryJournal.aliases]
        : [...secondaryJournal.aliases],
    },
    title: pickText(primary.title, secondary.title),
    authors: pickList(primary.authors, secondary.authors),
    year: primary.year ?? secondary.year,
    matchedBy: [...new Set([...primary.matchedBy, ...secondary.matchedBy])],
    matchConfidence: Math.max(primary.matchConfidence, secondary.matchConfidence),
  };
}

/** 边方向校验：`references` 要求 citingWork 是锚点，`citations` 要求 citedWork 是锚点。 */
export function isEdgeDirectionConsistent(
  edge: { citingWork: WorkIdentity; citedWork: WorkIdentity },
  direction: 'references' | 'citations',
  anchor: WorkIdentity,
): boolean {
  return direction === 'references'
    ? identitiesMatch(edge.citingWork, anchor)
    : identitiesMatch(edge.citedWork, anchor);
}

/** 边去重键：同一对端点加同一来源只保留一次。 */
export function edgeKey(edge: { citingWork: WorkIdentity; citedWork: WorkIdentity; provenance: { provider: string } }): string {
  return `${workKeyOrTitle(edge.citingWork)}=>${workKeyOrTitle(edge.citedWork)}|${edge.provenance.provider}`;
}
