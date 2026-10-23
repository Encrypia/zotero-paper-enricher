import type { CitationDirection, CitationEdge } from '../../contracts/citations.js';
import type { WorkIdentity } from '../../contracts/identity.js';
import type { Provenance } from '../../contracts/provenance.js';

/** 去掉 `https://doi.org/`、`doi:` 前缀并小写化，避免同一条边因写法不同重复。 */
export function normalizeDoi(doi: string | null | undefined): string | null {
  if (!doi) return null;
  let value = doi.trim();
  if (!value) return null;
  value = value.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
  value = value.replace(/^doi:\s*/i, '');
  value = value.trim().toLowerCase();
  return value || null;
}

/** OpenAlex 地址或裸 ID 统一为 `W123` 形式。 */
export function normalizeOpenAlexId(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = /(W\d+)\s*$/i.exec(trimmed);
  const id = match?.[1];
  return id ? id.toUpperCase() : trimmed;
}

function titleKey(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * 用于去重与合并的稳定键。
 * 优先强标识符；只有题名时退化为 题名+年份+第一作者，且仅用于同一批外部数据的去重。
 */
export function workKey(identity: WorkIdentity | null): string | null {
  if (!identity) return null;
  const doi = normalizeDoi(identity.doi);
  if (doi) return `doi:${doi}`;
  if (identity.pmid) return `pmid:${identity.pmid.trim().toLowerCase()}`;
  if (identity.arxivId) return `arxiv:${identity.arxivId.trim().toLowerCase()}`;
  const openAlexId = normalizeOpenAlexId(identity.openAlexId);
  if (openAlexId) return `openalex:${openAlexId}`;
  if (identity.semanticScholarId) return `s2:${identity.semanticScholarId.trim().toLowerCase()}`;
  if (identity.item) return `item:${identity.item.libraryId}/${identity.item.itemKey}`;
  const title = identity.title?.trim();
  if (title) {
    const firstAuthor = (identity.authors[0] ?? '').trim().toLowerCase();
    return `title:${titleKey(title)}|${identity.year ?? ''}|${firstAuthor}`;
  }
  return null;
}

/** 边两端（方向敏感）。 */
export function edgeEndpointsKey(edge: CitationEdge): string {
  const fallback = edge.unresolvedLabel?.trim()
    ? `label:${edge.unresolvedLabel.trim().toLowerCase()}`
    : 'label:unknown';
  const citing = workKey(edge.citingWork) ?? fallback;
  const cited = workKey(edge.citedWork) ?? fallback;
  return `${citing}->${cited}`;
}

/** 同一条边 + 同一来源只保留一条；不同来源必须各自保留。 */
export function edgeRecordKey(edge: CitationEdge): string {
  return `${edge.provenance.provider}|${edgeEndpointsKey(edge)}`;
}

/** 按契约方向组装边：references 时当前文献是 citing，citations 时当前文献是 cited。 */
export function orientEdge(
  seed: WorkIdentity,
  direction: CitationDirection,
  other: WorkIdentity,
  provenance: Provenance,
  unresolved = false,
  unresolvedLabel: string | null = null,
): CitationEdge {
  if (direction === 'references') {
    return { citingWork: seed, citedWork: other, provenance, unresolved, unresolvedLabel };
  }
  return { citingWork: other, citedWork: seed, provenance, unresolved, unresolvedLabel };
}

/** 当前文献是否位于该方向的正确一端。 */
export function isEdgeDirectionConsistent(
  edge: CitationEdge,
  seed: WorkIdentity,
  direction: CitationDirection,
): boolean {
  const seedKey = workKey(seed);
  if (seedKey === null) return false;
  const expected = direction === 'references' ? workKey(edge.citingWork) : workKey(edge.citedWork);
  return expected === seedKey;
}

export interface DirectionEnforcement {
  edge: CitationEdge;
  /** 来源给出的方向与契约相反，已经交换两端。 */
  corrected: boolean;
}

/**
 * 防止来源或适配器把 citing/cited 写反：当前文献必须在正确的一端。
 * 若来源把两端对调，这里交换而不是静默接受。
 */
export function enforceEdgeDirection(
  edge: CitationEdge,
  seed: WorkIdentity,
  direction: CitationDirection,
): DirectionEnforcement {
  if (isEdgeDirectionConsistent(edge, seed, direction)) return { edge, corrected: false };
  const inverted: CitationEdge = { ...edge, citingWork: edge.citedWork, citedWork: edge.citingWork };
  if (isEdgeDirectionConsistent(inverted, seed, direction)) return { edge: inverted, corrected: true };
  return { edge, corrected: false };
}

/** 同一逻辑边（方向敏感）按来源分组，保留多来源证据。 */
export function groupEdgesByEndpoints(edges: readonly CitationEdge[]): CitationEdge[][] {
  const groups = new Map<string, CitationEdge[]>();
  for (const edge of edges) {
    const key = edgeEndpointsKey(edge);
    const group = groups.get(key);
    if (group) group.push(edge);
    else groups.set(key, [edge]);
  }
  return [...groups.values()];
}

/** 去掉重复记录：同一来源的同一端点只留一条；不同来源各自保留。 */
export function dedupeEdges(edges: readonly CitationEdge[]): CitationEdge[] {
  const seen = new Set<string>();
  const result: CitationEdge[] = [];
  for (const edge of edges) {
    const key = edgeRecordKey(edge);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(edge);
  }
  return result;
}
