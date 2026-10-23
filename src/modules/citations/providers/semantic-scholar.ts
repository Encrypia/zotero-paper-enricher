import type { CitationEdge } from '../../../contracts/citations.js';
import {
  createJournalIdentity,
  createWorkIdentity,
  TITLE_ONLY_CONFIDENCE_CEILING,
  type WorkIdentity,
} from '../../../contracts/identity.js';
import type { HttpClient } from '../../../contracts/http.js';
import { createProvenance, type Provenance } from '../../../contracts/provenance.js';
import { ProviderFailureError } from '../../../core/failure.js';
import { citationError } from '../errors.js';
import type {
  CitationCountRequest,
  CitationCounts,
  CitationProvider,
  CitationProviderEdgePage,
  CitationProviderPageRequest,
} from '../types.js';
import { normalizeDoi, orientEdge, workKey } from '../work-key.js';
import { asNumber, asString, encodePath, isRecord, requestJson, stripUrlSecrets } from './http.js';

export const SEMANTIC_SCHOLAR_PROVIDER_ID = 'semantic_scholar';

const API_BASE = 'https://api.semanticscholar.org/graph/v1';

const LIST_FIELDS = 'title,year,authors,externalIds,venue';

export interface SemanticScholarProviderOptions {
  http: HttpClient;
  timeoutMs?: number;
}

/** Semantic Scholar 论文 ID：支持 paperId 与带前缀的 DOI/ARXIV/PMID。 */
function paperPath(identity: WorkIdentity): string | null {
  if (identity.semanticScholarId) return identity.semanticScholarId.trim();
  const doi = normalizeDoi(identity.doi);
  if (doi) return `DOI:${doi}`;
  if (identity.arxivId) return `ARXIV:${identity.arxivId.trim()}`;
  if (identity.pmid) return `PMID:${identity.pmid.trim()}`;
  return null;
}

/** citations 方向的条目放在 citingPaper，references 方向放在 citedPaper；写反即视为无效响应。 */
function entryKeyFor(direction: CitationProviderPageRequest['direction']): 'citingPaper' | 'citedPaper' {
  return direction === 'citations' ? 'citingPaper' : 'citedPaper';
}

function toWorkIdentity(paper: Record<string, unknown>): WorkIdentity {
  const external = isRecord(paper.externalIds) ? paper.externalIds : {};
  const doi = normalizeDoi(asString(external.DOI));
  const arxivId = asString(external.ArXiv);
  const pmid = asString(external.PubMed);
  const paperId = asString(paper.paperId);
  const title = asString(paper.title);
  const authors: string[] = [];
  if (Array.isArray(paper.authors)) {
    for (const author of paper.authors) {
      if (!isRecord(author)) continue;
      const name = asString(author.name);
      if (name) authors.push(name);
    }
  }
  const matchedBy: WorkIdentity['matchedBy'] = doi
    ? ['doi']
    : arxivId
      ? ['arxiv']
      : pmid
        ? ['pmid']
        : paperId
          ? ['semantic_scholar']
          : title
            ? ['title_author_year']
            : [];
  return createWorkIdentity({
    doi,
    arxivId,
    pmid,
    semanticScholarId: paperId,
    title,
    authors,
    year: asNumber(paper.year),
    journal: createJournalIdentity({ title: asString(paper.venue) }),
    matchedBy,
    matchConfidence: doi || arxivId || pmid || paperId ? 1 : title ? TITLE_ONLY_CONFIDENCE_CEILING : 0,
  });
}

function buildProvenance(fetchedAt: string, sourceUrl: string | null, note: string | null): Provenance {
  return createProvenance({
    provider: SEMANTIC_SCHOLAR_PROVIDER_ID,
    fetchedAt,
    sourceUrl: sourceUrl ? stripUrlSecrets(sourceUrl) : null,
    method: 'api',
    note,
  });
}

/**
 * Semantic Scholar Graph API 来源。
 * 分页用 offset/next；请求头 x-api-key 只来自 credentialRef 解析出的密钥。
 */
export function createSemanticScholarProvider(
  options: SemanticScholarProviderOptions,
): CitationProvider {
  const { http } = options;
  const timeoutMs = options.timeoutMs ?? 20_000;

  function headers(credential: string | null): Record<string, string> {
    const result: Record<string, string> = { Accept: 'application/json' };
    if (credential) result['x-api-key'] = credential;
    return result;
  }

  return {
    id: SEMANTIC_SCHOLAR_PROVIDER_ID,
    label: 'Semantic Scholar',
    supports(): boolean {
      return true;
    },
    async fetchPage(request: CitationProviderPageRequest): Promise<CitationProviderEdgePage> {
      const path = paperPath(request.identity);
      if (!path) {
        throw new ProviderFailureError(
          citationError(
            'unsupported',
            '缺少 Semantic Scholar 可用的标识（paperId/doi/arxiv/pmid）',
            SEMANTIC_SCHOLAR_PROVIDER_ID,
          ),
        );
      }
      const offset = Math.max(0, Number.parseInt(request.cursor ?? '0', 10) || 0);
      const endpoint = request.direction === 'citations' ? 'citations' : 'references';
      const url =
        `${API_BASE}/paper/${encodePath(path)}/${endpoint}` +
        `?fields=${encodeURIComponent(LIST_FIELDS)}&limit=${request.limit}&offset=${offset}`;
      const payload = await requestJson(
        http,
        url,
        { headers: headers(request.credential), timeoutMs, signal: request.signal },
        SEMANTIC_SCHOLAR_PROVIDER_ID,
      );
      if (!isRecord(payload) || !Array.isArray(payload.data)) {
        throw new ProviderFailureError(
          citationError('invalid_response', 'Semantic Scholar 响应缺少 data', SEMANTIC_SCHOLAR_PROVIDER_ID),
        );
      }
      const expectedKey = entryKeyFor(request.direction);
      const entries = payload.data;
      const edges: CitationEdge[] = [];
      let missingExpected = 0;
      let skipped = 0;
      for (const entry of entries) {
        if (!isRecord(entry)) {
          skipped += 1;
          continue;
        }
        const paper = entry[expectedKey];
        if (!isRecord(paper)) {
          missingExpected += 1;
          continue;
        }
        const other = toWorkIdentity(paper);
        if (workKey(other) === null) {
          skipped += 1;
          continue;
        }
        const provenance = buildProvenance(request.fetchedAt, url, null);
        edges.push(orientEdge(request.identity, request.direction, other, provenance));
      }
      if (entries.length > 0 && edges.length === 0 && missingExpected > 0) {
        // 典型症状：把 citations 的 citingPaper 与 references 的 citedPaper 对调，方向会整体反转。
        throw new ProviderFailureError(
          citationError(
            'invalid_response',
            `Semantic Scholar 的 ${endpoint} 响应中没有 ${expectedKey} 字段，疑似方向反转`,
            SEMANTIC_SCHOLAR_PROVIDER_ID,
          ),
        );
      }
      const next = asNumber(payload.next);
      const noteParts: string[] = [];
      if (missingExpected > 0) noteParts.push(`${missingExpected} 条记录缺少 ${expectedKey}，已跳过`);
      if (skipped > 0) noteParts.push(`${skipped} 条记录缺少可解析标识，已跳过`);
      return {
        edges,
        nextCursor: next === null ? null : String(next),
        exhausted: next === null,
        truncatedReason: missingExpected > 0 || skipped > 0 ? noteParts.join('；') : null,
        sourceUrl: url,
        note: noteParts.length ? noteParts.join('；') : null,
        reportedCount: asNumber(payload.total),
      };
    },
    async fetchCounts(request: CitationCountRequest): Promise<CitationCounts> {
      const path = paperPath(request.identity);
      if (!path) {
        throw new ProviderFailureError(
          citationError(
            'unsupported',
            '缺少 Semantic Scholar 可用的标识（paperId/doi/arxiv/pmid）',
            SEMANTIC_SCHOLAR_PROVIDER_ID,
          ),
        );
      }
      const url = `${API_BASE}/paper/${encodePath(path)}?fields=citationCount,referenceCount`;
      const payload = await requestJson(
        http,
        url,
        { headers: headers(request.credential), timeoutMs, signal: request.signal },
        SEMANTIC_SCHOLAR_PROVIDER_ID,
      );
      if (!isRecord(payload)) {
        throw new ProviderFailureError(
          citationError('invalid_response', 'Semantic Scholar 计数响应无法解析', SEMANTIC_SCHOLAR_PROVIDER_ID),
        );
      }
      return {
        citingWorks: asNumber(payload.citationCount),
        referencedWorks: asNumber(payload.referenceCount),
        sourceUrl: url,
      };
    },
  };
}
