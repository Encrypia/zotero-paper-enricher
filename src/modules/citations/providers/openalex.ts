import {createTaskResponseCache} from './task-cache.js';
import type { CitationEdge } from '../../../contracts/citations.js';
import { createJournalIdentity, createWorkIdentity, TITLE_ONLY_CONFIDENCE_CEILING, type WorkIdentity } from '../../../contracts/identity.js';
import type { HttpClient } from '../../../contracts/http.js';
import { createProvenance, type Provenance } from '../../../contracts/provenance.js';
import { ProviderFailureError, failureFrom } from '../../../core/failure.js';
import { citationError } from '../errors.js';
import type {
  CitationCountRequest,
  CitationCounts,
  CitationProvider,
  CitationProviderEdgePage,
  CitationProviderPageRequest,
} from '../types.js';
import { normalizeDoi, normalizeOpenAlexId, orientEdge } from '../work-key.js';
import { asNumber, asString, encodePath, isRecord, requestJson, stripUrlSecrets } from './http.js';

export const OPENALEX_PROVIDER_ID = 'openalex';

const API_BASE = 'https://api.openalex.org';

export interface OpenAlexProviderOptions {
  http: HttpClient;
  timeoutMs?: number;
}

interface OpenAlexWork {
  id?: unknown;
  doi?: unknown;
  title?: unknown;
  display_name?: unknown;
  publication_year?: unknown;
  authorships?: unknown;
  referenced_works?: unknown;
  referenced_works_count?: unknown;
  cited_by_count?: unknown;
  counts_by_year?: unknown;
  primary_location?: unknown;
}

function parseWork(value: unknown): OpenAlexWork | null {
  return isRecord(value) ? (value as OpenAlexWork) : null;
}

function toWorkIdentity(work: OpenAlexWork): WorkIdentity {
  const doi = normalizeDoi(asString(work.doi));
  const openAlexId = normalizeOpenAlexId(asString(work.id));
  const title = asString(work.title) ?? asString(work.display_name);
  const authorships = Array.isArray(work.authorships) ? work.authorships : [];
  const authors: string[] = [];
  for (const authorship of authorships) {
    if (!isRecord(authorship)) continue;
    const author = isRecord(authorship.author) ? authorship.author : null;
    const name = asString(author?.display_name);
    if (name) authors.push(name);
  }
  const primaryLocation = isRecord(work.primary_location) ? work.primary_location : null;
  const source = primaryLocation && isRecord(primaryLocation.source) ? primaryLocation.source : null;
  const journal = createJournalIdentity({
    issnL: asString(source?.issn_l),
    title: asString(source?.display_name),
  });
  const matchedBy: WorkIdentity['matchedBy'] = doi
    ? ['doi']
    : openAlexId
      ? ['openalex']
      : title
        ? ['title_author_year']
        : [];
  return createWorkIdentity({
    doi,
    openAlexId,
    title,
    authors,
    year: asNumber(work.publication_year),
    journal,
    matchedBy,
    matchConfidence: doi || openAlexId ? 1 : title ? TITLE_ONLY_CONFIDENCE_CEILING : 0,
  });
}

/** OpenAlex 单篇地址：优先 W ID，其次 DOI/PMID 前缀。 */
function workPath(identity: WorkIdentity): string | null {
  const openAlexId = normalizeOpenAlexId(identity.openAlexId);
  if (openAlexId) return openAlexId;
  const doi = normalizeDoi(identity.doi);
  if (doi) return `doi:${doi}`;
  if (identity.pmid) return `pmid:${identity.pmid.trim()}`;
  return null;
}

function buildProvenance(fetchedAt: string, sourceUrl: string | null, note: string | null): Provenance {
  return createProvenance({
    provider: OPENALEX_PROVIDER_ID,
    fetchedAt,
    sourceUrl: sourceUrl ? stripUrlSecrets(sourceUrl) : null,
    method: 'api',
    note,
  });
}

/**
 * OpenAlex 来源。
 * - citations：`filter=cites:W…` 游标分页，来源报告 `meta.count`；
 * - references：单篇的 `referenced_works` 数组，本地按 offset 分页（该接口不提供引用列表分页）；
 * - 计数：`cited_by_count` / `referenced_works_count`，缺失为 null。
 */
export function createOpenAlexProvider(options: OpenAlexProviderOptions): CitationProvider {
  const { http } = options;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const cachedWork = createTaskResponseCache<unknown>();
  const idCache = new Map<string, string>();

  function headers(credential: string | null): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'ZoteroPaperEnricher' };
    if (credential) headers.Authorization = `Bearer ${credential}`;
    return headers;
  }

  async function fetchWork(
    identity: WorkIdentity,
    request: { signal: AbortSignal; credential: string | null },
  ): Promise<{ work: OpenAlexWork; url: string }> {
    const path = workPath(identity);
    if (!path) {
      throw new ProviderFailureError(
        citationError('unsupported', '缺少 OpenAlex 可用的标识（openAlexId/doi/pmid）', OPENALEX_PROVIDER_ID),
      );
    }
    const url = `${API_BASE}/works/${encodePath(path)}`;
    const payload = await cachedWork(request.signal,url,request.credential,()=>requestJson(
      http,
      url,
      { headers: headers(request.credential), timeoutMs, signal: request.signal },
      OPENALEX_PROVIDER_ID,
    ));
    const work = parseWork(payload);
    if (!work) {
      throw new ProviderFailureError(citationError('invalid_response', 'OpenAlex 工作对象无法解析', OPENALEX_PROVIDER_ID));
    }
    const resolvedId = normalizeOpenAlexId(asString(work.id));
    if (resolvedId) idCache.set(path, resolvedId);
    return { work, url };
  }

  async function listingPage(request: CitationProviderPageRequest): Promise<CitationProviderEdgePage> {
    const path = workPath(request.identity);
    if (!path) {
      throw new ProviderFailureError(
        citationError('unsupported', '缺少 OpenAlex 可用的标识（openAlexId/doi/pmid）', OPENALEX_PROVIDER_ID),
      );
    }
    const cachedId = idCache.get(path) ?? normalizeOpenAlexId(request.identity.openAlexId);
    let workId = cachedId ?? null;
    let workUrl: string | null = null;
    if (!workId) {
      const resolved = await fetchWork(request.identity, request);
      workId = normalizeOpenAlexId(asString(resolved.work.id));
      workUrl = resolved.url;
    }
    if (!workId) {
      throw new ProviderFailureError(citationError('invalid_response', 'OpenAlex 未返回工作 ID', OPENALEX_PROVIDER_ID));
    }
    const cursor = request.cursor ?? '*';
    const basic = /^basic:(\d+)$/.exec(cursor);
    const offset = basic ? Number(basic[1]) : 0;
    if(basic && offset >= 10000){
      if(request.credential)return listingPage({...request,cursor:null,resumeOffset:0});
      throw new ProviderFailureError(citationError('access_denied','OpenAlex基础分页达到来源10000条限制；继续需要有效API Key，已有断点保留',OPENALEX_PROVIDER_ID,401));
    }
    let perPage=Math.min(100,request.limit,basic?10000-offset:request.limit);
    if(basic)while(perPage>1&&offset%perPage!==0)perPage--;
    const url =
      `${API_BASE}/works?filter=cites:${encodeURIComponent(workId)}` +
      (basic ? `&per-page=${perPage}&page=${offset/perPage+1}` : `&per-page=${perPage}&cursor=${encodeURIComponent(cursor)}`);
    let payload:unknown;
    try{payload = await requestJson(http,url,{headers:headers(request.credential),timeoutMs,signal:request.signal},OPENALEX_PROVIDER_ID);}
    catch(error){
      if(!basic&&!request.credential&&failureFrom(error,OPENALEX_PROVIDER_ID).httpStatus===401&&request.resumeOffset!==undefined)return listingPage({...request,cursor:`basic:${request.resumeOffset}`});
      throw error;
    }
    if (!isRecord(payload)) {
      throw new ProviderFailureError(citationError('invalid_response', 'OpenAlex 分页响应无法解析', OPENALEX_PROVIDER_ID));
    }
    const results = payload.results;
    if (!Array.isArray(results)) {
      throw new ProviderFailureError(citationError('invalid_response', 'OpenAlex 响应缺少 results', OPENALEX_PROVIDER_ID));
    }
    const meta = isRecord(payload.meta) ? payload.meta : {};
    const reported = asNumber(meta.count);
    const basicFinished=results.length===0||results.length<perPage||(reported!==null&&offset+results.length>=reported);
    const nextCursor = basic ? basicFinished ? null : `basic:${offset+results.length}` : asString(meta.next_cursor);
    const edges: CitationEdge[] = [];
    for (const entry of results) {
      const work = parseWork(entry);
      if (!work) continue;
      const other = toWorkIdentity(work);
      const provenance = buildProvenance(request.fetchedAt, url, null);
      edges.push(orientEdge(request.identity, 'citations', other, provenance));
    }
    return {
      edges,
      nextCursor,
      exhausted: nextCursor === null,
      truncatedReason: null,
      sourceUrl: workUrl ?? url,
      note: null,
      reportedCount: asNumber(meta.count),
    };
  }

  async function referencePage(request: CitationProviderPageRequest): Promise<CitationProviderEdgePage> {
    const { work, url } = await fetchWork(request.identity, request);
    const rawRefs = Array.isArray(work.referenced_works) ? work.referenced_works : [];
    const refIds = rawRefs
      .map((value) => normalizeOpenAlexId(asString(value)))
      .filter((value): value is string => value !== null);
    const offset = Math.max(0, Number.parseInt(request.cursor ?? '0', 10) || 0);
    const slice = refIds.slice(offset, offset + Math.max(0, request.limit));
    const nextOffset = offset + slice.length;
    const hasMore = nextOffset < refIds.length;
    const reported = asNumber(work.referenced_works_count);
    const edges: CitationEdge[] = slice.map((refId) => {
      const other = createWorkIdentity({
        openAlexId: refId,
        matchedBy: ['openalex'],
        matchConfidence: 1,
      });
      const provenance = buildProvenance(request.fetchedAt, url, 'references 只含 OpenAlex ID');
      return orientEdge(request.identity, 'references', other, provenance);
    });
    return {
      edges,
      nextCursor: hasMore ? String(nextOffset) : null,
      exhausted: !hasMore,
      truncatedReason: null,
      sourceUrl: url,
      note: 'OpenAlex 的单篇对象只给出被引文献 ID，未回填题名与作者',
      reportedCount: reported ?? refIds.length,
    };
  }

  return {
    id: OPENALEX_PROVIDER_ID,
    label: 'OpenAlex',
    supports(): boolean {
      return true;
    },
    async fetchPage(request: CitationProviderPageRequest): Promise<CitationProviderEdgePage> {
      if (request.direction === 'citations') return listingPage(request);
      return referencePage(request);
    },
    async fetchCounts(request: CitationCountRequest): Promise<CitationCounts> {
      const { work, url } = await fetchWork(request.identity, request);
      return {
        citingWorks: asNumber(work.cited_by_count),
        referencedWorks: asNumber(work.referenced_works_count),
        ...(work.counts_by_year === undefined ? {} : { citingWorksByYear: parseAnnualCitations(work.counts_by_year) }),
        sourceUrl: url,
      };
    },
  };
}

/** OpenAlex 在十年覆盖范围内省略零值年份；异常序列整体视为未知。 */
export function parseAnnualCitations(value: unknown): {year:number;count:number}[] | null {
  if (!Array.isArray(value)) return null;
  const result: {year:number;count:number}[] = [];
  const seen = new Set<number>();
  for (const row of value) {
    if (!isRecord(row) || !Number.isInteger(row.year) || !Number.isInteger(row.cited_by_count) || Number(row.cited_by_count) < 0 || seen.has(Number(row.year))) return null;
    seen.add(Number(row.year));
    result.push({year:Number(row.year),count:Number(row.cited_by_count)});
  }
  return result.sort((a,b)=>a.year-b.year);
}

/** 供测试与集成复用：OpenAlex 只读取候选条目的题名/年份/作者。 */
export function openAlexWorkToIdentity(value: unknown): WorkIdentity | null {
  const work = parseWork(value);
  return work ? toWorkIdentity(work) : null;
}
