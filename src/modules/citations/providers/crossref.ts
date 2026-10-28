import {createTaskResponseCache} from './task-cache.js';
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
import { normalizeDoi, orientEdge } from '../work-key.js';
import { asNumber, asString, isRecord, requestJson, stripUrlSecrets } from './http.js';

export const CROSSREF_PROVIDER_ID = 'crossref';

const API_BASE = 'https://api.crossref.org';
function headers(credential:string|null):Record<string,string>{
  return {Accept:'application/json','User-Agent':'ZoteroPaperEnricher',...(credential?{'Crossref-Plus-API-Token':`Bearer ${credential}`}:{})};
}

export interface CrossrefProviderOptions {
  http: HttpClient;
  timeoutMs?: number;
}

interface CrossrefReference {
  label?: unknown;
  'reference-number'?: unknown;
  DOI?: unknown;
  'article-title'?: unknown;
  unstructured?: unknown;
  author?: unknown;
  year?: unknown;
  'journal-title'?: unknown;
  key?: unknown;
}

/** 无 DOI 的参考文献只做展示标签，不按题名猜配。 */
function referenceLabel(reference: CrossrefReference): string | null {
  const unstructured = asString(reference.unstructured);
  if (unstructured) return unstructured.trim();
  const title = asString(reference['article-title']);
  if (title) return title.trim();
  const author = asString(reference.author);
  const year = asString(reference.year) ?? (typeof reference.year === 'number' ? String(reference.year) : null);
  const journal = asString(reference['journal-title']);
  const parts = [author, year, journal].filter((part): part is string => Boolean(part && part.trim()));
  if (parts.length) return parts.join(' ');
  return asString(reference.key);
}

function buildProvenance(fetchedAt: string, sourceUrl: string | null, note: string | null): Provenance {
  return createProvenance({
    provider: CROSSREF_PROVIDER_ID,
    fetchedAt,
    sourceUrl: sourceUrl ? stripUrlSecrets(sourceUrl) : null,
    method: 'api',
    note,
  });
}

/**
 * Crossref 来源：只提供**参考文献**（当前文献引用了谁），不提供被引方向。
 * 参考文献常缺 DOI；这类记录保留 unresolved=true + unresolvedLabel，不丢弃、不按题名猜配。
 */
export function createCrossrefProvider(options: CrossrefProviderOptions): CitationProvider {
  const { http } = options;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const cachedWork = createTaskResponseCache<unknown>();

  return {
    id: CROSSREF_PROVIDER_ID,
    label: 'Crossref',
    supports(direction) {
      return direction === 'references';
    },
    async fetchPage(request: CitationProviderPageRequest): Promise<CitationProviderEdgePage> {
      if (request.direction !== 'references') {
        throw new ProviderFailureError(
          citationError('unsupported', 'Crossref 不提供被引方向', CROSSREF_PROVIDER_ID),
        );
      }
      const doi = normalizeDoi(request.identity.doi);
      if (!doi) {
        throw new ProviderFailureError(
          citationError('unsupported', 'Crossref 只支持按 DOI 查询参考文献', CROSSREF_PROVIDER_ID),
        );
      }
      const url = `${API_BASE}/works/${encodeURIComponent(doi)}`;
      const payload = await cachedWork(request.signal,url,request.credential,()=>requestJson(
        http,
        url,
        {
          headers: headers(request.credential),
          timeoutMs,
          signal: request.signal,
        },
        CROSSREF_PROVIDER_ID,
      ));
      if (!isRecord(payload) || !isRecord(payload.message)) {
        throw new ProviderFailureError(
          citationError('invalid_response', 'Crossref 响应缺少 message', CROSSREF_PROVIDER_ID),
        );
      }
      const message = payload.message;
      const rawReferences = Array.isArray(message.reference) ? message.reference : [];
      const references = rawReferences.filter(isRecord) as CrossrefReference[];
      const offset = Math.max(0, Number.parseInt(request.cursor ?? '0', 10) || 0);
      const slice = references.slice(offset, offset + Math.max(0, request.limit));
      const nextOffset = offset + slice.length;
      const hasMore = nextOffset < references.length;
      const edges: CitationEdge[] = [];
      let unresolvedCount = 0;
      for (const reference of slice) {
        // key和数组位置未必是原文编号；只接受来源明确给出的数字标签。
        const numberText=String(reference.label??reference['reference-number']??'').trim();
        const numberMatch=/^\[?(\d+)\]?\.?$/.exec(numberText);
        const referenceNumber=numberMatch?Number(numberMatch[1]):null;
        const citedDoi = normalizeDoi(asString(reference.DOI));
        const label = referenceLabel(reference);
        if (citedDoi) {
          const cited: WorkIdentity = createWorkIdentity({
            doi: citedDoi,
            title: asString(reference['article-title']),
            authors: asString(reference.author) ? [asString(reference.author) as string] : [],
            year: typeof reference.year === 'number' ? reference.year : null,
            journal: createJournalIdentity({ title: asString(reference['journal-title']) }),
            matchedBy: ['doi'],
            matchConfidence: 1,
          });
          edges.push(orientEdge(request.identity, 'references', cited, buildProvenance(request.fetchedAt, url, null)));
          if(referenceNumber&&referenceNumber<=1000000)edges[edges.length-1]!.referenceNumber=referenceNumber;
          continue;
        }
        unresolvedCount += 1;
        const title = asString(reference['article-title']);
        const cited: WorkIdentity = createWorkIdentity({
          title,
          authors: asString(reference.author) ? [asString(reference.author) as string] : [],
          year: typeof reference.year === 'number' ? reference.year : null,
          journal: createJournalIdentity({ title: asString(reference['journal-title']) }),
          matchedBy: title ? ['title_author_year'] : [],
          matchConfidence: title ? TITLE_ONLY_CONFIDENCE_CEILING : 0,
        });
        edges.push(
          orientEdge(
            request.identity,
            'references',
            cited,
            buildProvenance(request.fetchedAt, url, '参考文献缺少 DOI，保留未解析记录'),
            true,
            label ?? '（原文未提供可解析标识）',
          ),
        );
        if(referenceNumber&&referenceNumber<=1000000)edges[edges.length-1]!.referenceNumber=referenceNumber;
      }
      const reported = asNumber(message['reference-count']);
      const note =
        unresolvedCount > 0
          ? `${unresolvedCount} 条参考文献缺少 DOI，已按未解析记录保留（unresolved=true）`
          : null;
      return {
        edges,
        nextCursor: hasMore ? String(nextOffset) : null,
        exhausted: !hasMore,
        truncatedReason: null,
        sourceUrl: url,
        note,
        reportedCount: reported ?? references.length,
      };
    },
    async fetchCounts(request: CitationCountRequest): Promise<CitationCounts> {
      const doi = normalizeDoi(request.identity.doi);
      if (!doi) {
        throw new ProviderFailureError(
          citationError('unsupported', 'Crossref 只支持按 DOI 查询计数', CROSSREF_PROVIDER_ID),
        );
      }
      const url = `${API_BASE}/works/${encodeURIComponent(doi)}`;
      const payload = await cachedWork(request.signal,url,request.credential,()=>requestJson(
        http,
        url,
        {
          headers: headers(request.credential),
          timeoutMs,
          signal: request.signal,
        },
        CROSSREF_PROVIDER_ID,
      ));
      if (!isRecord(payload) || !isRecord(payload.message)) {
        throw new ProviderFailureError(
          citationError('invalid_response', 'Crossref 响应缺少 message', CROSSREF_PROVIDER_ID),
        );
      }
      return {
        // Crossref 的 is-referenced-by-count 只覆盖 Crossref 自身收录的引用，仍是单一来源计数。
        citingWorks: asNumber(payload.message['is-referenced-by-count']),
        referencedWorks: asNumber(payload.message['reference-count']),
        sourceUrl: url,
      };
    },
  };
}
