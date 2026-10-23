/**
 * 文献身份映射（纯本地，不联网）。
 *
 * 规则：
 * - 跨设备唯一键是 libraryId + itemKey，不使用 itemID；
 * - 期刊身份以 ISSN / ISSN-L 优先，题名与别名只作辅助；
 * - 仅题名匹配的置信度上限为 `TITLE_ONLY_CONFIDENCE_CEILING`(0.5)，
 *   且必须结合作者与年份才能提高置信度；这类结果不得自动写入。
 */

import type { IdentityField, JournalIdentity, WorkIdentity } from '../../contracts/identity.js';
import { TITLE_ONLY_CONFIDENCE_CEILING, createJournalIdentity, createWorkIdentity } from '../../contracts/identity.js';
import type { ZoteroItemRecord } from './zotero.js';
import {
  harvestIdentifiers,
  normalizeArxivId,
  normalizeDoi,
  normalizeOpenAlexId,
  normalizePmid,
  normalizeSemanticScholarId,
  type IdentifierHarvest,
} from './doi.js';
import { extractIssns, normalizeIssn, parseJournalExtra, type JournalAliasTable } from './issn.js';
import { authorTokens, cleanText, normalizeTitle, parseYear } from './text.js';

export { authorTokens, cleanText, normalizeTitle, parseYear } from './text.js';

export function collectAuthors(record: ZoteroItemRecord): string[] {
  const authors = record.creators.filter((creator) => creator.creatorType === 'author');
  const source = authors.length ? authors : record.creators;
  return source
    .map((creator) => {
      if (creator.name) return creator.name;
      const family = creator.lastName ?? '';
      const given = creator.firstName ?? '';
      return `${given} ${family}`.trim();
    })
    .filter((name) => name.length > 0);
}

export function buildJournalIdentity(record: ZoteroItemRecord, aliasTable?: JournalAliasTable): JournalIdentity {
  const fieldIssns = extractIssns(record.fields.ISSN ?? record.fields.issn ?? null);
  const extra = parseJournalExtra(record.fields.extra ?? null);
  const issn = fieldIssns[0] ?? extra.issns[0] ?? null;
  const issnL = extra.issnLs[0] ?? null;
  const title = cleanText(record.fields.publicationTitle ?? null);
  const abbreviation = cleanText(record.fields.journalAbbreviation ?? null);
  const aliases = abbreviation ? [abbreviation] : [];
  if (!aliasTable) {
    return createJournalIdentity({ issn, issnL, title, aliases });
  }
  const resolved = aliasTable.resolve({ issn, issnL, title, aliases });
  return createJournalIdentity({
    issn: normalizeIssn(resolved.issn) ?? issn,
    issnL: normalizeIssn(resolved.issnL) ?? issnL,
    title: resolved.title ?? title,
    aliases: [...new Set([...resolved.aliases, ...aliases])],
  });
}

function titleConfidence(input: { title: string | null; authorCount: number; year: number | null }): number {
  if (!input.title) return 0.1;
  const corroborated = (input.authorCount > 0 ? 1 : 0) + (input.year !== null ? 1 : 0);
  if (corroborated === 2) return 0.7;
  if (corroborated === 1) return 0.55;
  return Number((TITLE_ONLY_CONFIDENCE_CEILING * 0.8).toFixed(2));
}

export interface BuiltWorkIdentity {
  identity: WorkIdentity;
  conflicts: string[];
  titleOnly: boolean;
  harvest: IdentifierHarvest;
}

/** 把库内条目映射为 WorkIdentity；不发起网络请求。 */
export function buildWorkIdentity(record: ZoteroItemRecord, aliasTable?: JournalAliasTable): BuiltWorkIdentity {
  const harvest = harvestIdentifiers({ fields: record.fields });
  const title = cleanText(record.fields.title ?? null);
  const authors = collectAuthors(record);
  const year = parseYear(record.fields.date ?? null);

  const strongFields: IdentityField[] = [];
  if (harvest.doi) strongFields.push('doi');
  if (harvest.pmid) strongFields.push('pmid');
  if (harvest.arxivId) strongFields.push('arxiv');
  if (harvest.openAlexId) strongFields.push('openalex');
  if (harvest.semanticScholarId) strongFields.push('semantic_scholar');

  const titleOnly = strongFields.length === 0 && Boolean(title);
  const matchedBy: IdentityField[] = ['zotero_item', ...strongFields];
  if (titleOnly) matchedBy.push('title_author_year');
  const matchConfidence = strongFields.length
    ? 1
    : titleConfidence({ title, authorCount: authors.length, year });

  const identity = createWorkIdentity({
    item: { ...record.ref },
    doi: harvest.doi,
    pmid: harvest.pmid,
    arxivId: harvest.arxivId,
    openAlexId: harvest.openAlexId,
    semanticScholarId: harvest.semanticScholarId,
    journal: buildJournalIdentity(record, aliasTable),
    title,
    authors,
    year,
    matchedBy,
    matchConfidence,
  });
  return { identity, conflicts: harvest.conflicts, titleOnly, harvest };
}

export interface IdentityComparison {
  confidence: number;
  matchedBy: IdentityField[];
  conflicts: string[];
}

const STRONG_NORMALIZERS: ReadonlyArray<{
  field: IdentityField;
  key: 'pmid' | 'arxivId' | 'openAlexId' | 'semanticScholarId';
  normalize: (value: string | null | undefined) => string | null;
  label: string;
}> = [
  { field: 'pmid', key: 'pmid', normalize: normalizePmid, label: 'PMID' },
  { field: 'arxiv', key: 'arxivId', normalize: normalizeArxivId, label: 'arXiv' },
  { field: 'openalex', key: 'openAlexId', normalize: normalizeOpenAlexId, label: 'OpenAlex' },
  { field: 'semantic_scholar', key: 'semanticScholarId', normalize: normalizeSemanticScholarId, label: '语义学者' },
];

/**
 * 比较两个身份描述是否指向同一文献。
 *
 * 强标识一致时置信度为 1；不一致时直接判为冲突（confidence=0）。
 * 没有强标识时只能按题名 + 作者 + 年份比较：
 * 仅题名一致给 0.4，题名+年份或题名+作者给 0.6，三者一致给 0.8。
 */
export function compareIdentity(query: Partial<WorkIdentity>, candidate: Partial<WorkIdentity>): IdentityComparison {
  const conflicts: string[] = [];
  const queryDoi = normalizeDoi(query.doi ?? null);
  const candidateDoi = normalizeDoi(candidate.doi ?? null);
  if (queryDoi && candidateDoi) {
    if (queryDoi === candidateDoi) {
      return { confidence: 1, matchedBy: ['doi'], conflicts: [] };
    }
    conflicts.push(`DOI 不一致：${queryDoi} ≠ ${candidateDoi}`);
  }

  const strongMatches: IdentityField[] = [];
  for (const entry of STRONG_NORMALIZERS) {
    const left = entry.normalize(query[entry.key] ?? null);
    const right = entry.normalize(candidate[entry.key] ?? null);
    if (!left || !right) continue;
    if (left === right) strongMatches.push(entry.field);
    else conflicts.push(`${entry.label} 不一致：${left} ≠ ${right}`);
  }
  if (conflicts.length) return { confidence: 0, matchedBy: [], conflicts };
  if (strongMatches.length) return { confidence: 1, matchedBy: strongMatches, conflicts: [] };

  const queryTitle = normalizeTitle(query.title ?? null);
  const candidateTitle = normalizeTitle(candidate.title ?? null);
  if (!queryTitle || !candidateTitle || queryTitle !== candidateTitle) {
    return { confidence: 0, matchedBy: [], conflicts: [] };
  }

  const queryAuthors = authorTokens(query.authors ?? []);
  const candidateAuthors = authorTokens(candidate.authors ?? []);
  const authorsComparable = queryAuthors.length > 0 && candidateAuthors.length > 0;
  const authorOverlap = authorsComparable && queryAuthors.some((token) => candidateAuthors.includes(token));
  if (authorsComparable && !authorOverlap) return { confidence: 0, matchedBy: [], conflicts: [] };

  const queryYear = query.year ?? null;
  const candidateYear = candidate.year ?? null;
  const yearsComparable = queryYear !== null && candidateYear !== null;
  if (yearsComparable && queryYear !== candidateYear) return { confidence: 0, matchedBy: [], conflicts: [] };

  let score = 0.4;
  if (authorOverlap) score += 0.2;
  if (yearsComparable) score += 0.2;
  if (!authorOverlap && !yearsComparable) {
    score = Math.min(score, TITLE_ONLY_CONFIDENCE_CEILING);
  }
  return { confidence: Number(score.toFixed(2)), matchedBy: ['title_author_year'], conflicts: [] };
}

/** 可用于跨设备/跨来源比对的强标识字段；题名不算。 */
export function strongIdentifierFields(identity: Partial<WorkIdentity>): IdentityField[] {
  const fields: IdentityField[] = [];
  if (normalizeDoi(identity.doi ?? null)) fields.push('doi');
  for (const entry of STRONG_NORMALIZERS) {
    if (entry.normalize(identity[entry.key] ?? null)) fields.push(entry.field);
  }
  return fields;
}

/** 引文图、指标缓存等插件存储的记录键：强标识优先，最后退回题名+年份。 */
export function workIdentityKey(identity: Partial<WorkIdentity>): string | null {
  const doi = normalizeDoi(identity.doi ?? null);
  if (doi) return `doi:${doi}`;
  for (const entry of STRONG_NORMALIZERS) {
    const value = entry.normalize(identity[entry.key] ?? null);
    if (value) return `${entry.field}:${value}`;
  }
  const title = normalizeTitle(identity.title ?? null);
  if (title) return `title:${title}|${identity.year ?? ''}`;
  return null;
}

/** 期刊是否只有辅助信息（用于给调用方标注“需人工确认”）。 */
export function journalIdentityNeedsReview(journal: JournalIdentity): boolean {
  return !journal.issn && !journal.issnL;
}
