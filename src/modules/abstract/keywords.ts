import type { KeywordCandidate, KeywordResult } from '../../contracts/abstract.js';
import type { WorkIdentity } from '../../contracts/identity.js';
import type { HttpClient } from '../../contracts/http.js';
import type { JobContext } from '../../contracts/jobs.js';
import { createProvenance } from '../../contracts/provenance.js';
import { cancelled, failed, notFound, succeeded, type ProviderAttempt } from '../../contracts/results.js';
import { invalidResponseError, requestJson, type RetryPolicy } from './http.js';
import { asRecord } from './json.js';
import { normalizeDoi } from './text.js';

/**
 * 作者关键词查询。
 *
 * 与摘要解耦：摘要「只填空值」，而关键词常在有摘要的条目上依然缺失，所以单独查询。
 * - OpenAlex `keywords[]`：覆盖最好；
 * - Europe PMC `keywordList.keyword[]`：生物医学作者关键词，另外带回 MeSH 主题词。
 * Crossref 的 `subject[]` 实测长期为空、Semantic Scholar 没有关键词字段，因此不查。
 */
export interface FindKeywordsOptions {
  http: HttpClient;
  retry?: RetryPolicy;
  now?: () => string;
}

const MAX_KEYWORDS = 20;

function uniqueKeywords(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const clean = value.replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 80) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
}

/** OpenAlex keywords：`keywords: [{ display_name }]`。 */
export function parseOpenAlexKeywords(record: Record<string, unknown> | null): string[] {
  const list = record?.keywords;
  if (!Array.isArray(list)) return [];
  return uniqueKeywords(list.map(entry => String(asRecord(entry)?.display_name ?? '')));
}

/** Europe PMC：`keywordList.keyword[]` 与 `meshHeadingList.meshHeading[].descriptorName`。 */
export function parseEuropePmcKeywords(record: Record<string, unknown> | null): { keywords: string[]; meshTerms: string[] } {
  const keywords = asRecord(record?.keywordList)?.keyword;
  const headings = asRecord(record?.meshHeadingList)?.meshHeading;
  return {
    keywords: uniqueKeywords(Array.isArray(keywords) ? keywords.map(entry => String(entry ?? '')) : []),
    meshTerms: uniqueKeywords(Array.isArray(headings)
      ? headings.map(entry => String(asRecord(entry)?.descriptorName ?? ''))
      : []),
  };
}

export function createKeywordFetcher(options: FindKeywordsOptions) {
  const now = options.now ?? (() => new Date().toISOString());

  async function getJson(url: string, ctx: JobContext, provider: string): Promise<Record<string, unknown> | null> {
    const { data } = await requestJson(options.http, url, { provider }, ctx, options.retry ?? {});
    return asRecord(data);
  }

  return {
    async findKeywords(identity: WorkIdentity, ctx: JobContext): Promise<KeywordResult> {
      const attempts: ProviderAttempt[] = [];
      const keywords: string[] = [];
      let meshTerms: string[] = [];
      const sources: string[] = [];
      const doi = normalizeDoi(identity.doi);

      if (ctx.signal.aborted) return cancelled(attempts);
      if (!doi) return notFound(attempts, '没有 DOI，无法查询作者关键词');

      const openAlexStarted = Date.now();
      try {
        const record = await getJson(`https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?select=id,doi,keywords`, ctx, 'openalex');
        const found = parseOpenAlexKeywords(record);
        attempts.push({ provider: 'openalex', status: found.length ? 'success' : 'not_found', error: null, durationMs: Date.now() - openAlexStarted });
        if (found.length) { keywords.push(...found); sources.push('openalex'); }
      } catch (error) {
        attempts.push({
          provider: 'openalex', status: 'failed', durationMs: Date.now() - openAlexStarted,
          error: invalidResponseError('openalex', error instanceof Error ? error.message : String(error)),
        });
      }
      if (ctx.signal.aborted) return cancelled(attempts);

      const europeStarted = Date.now();
      try {
        const record = await getJson(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=DOI:%22${encodeURIComponent(doi)}%22&resultType=core&format=json`, ctx, 'europepmc');
        const results = asRecord(record?.resultList)?.result;
        const parsed = parseEuropePmcKeywords(Array.isArray(results) ? asRecord(results[0]) : null);
        attempts.push({
          provider: 'europepmc', durationMs: Date.now() - europeStarted, error: null,
          status: parsed.keywords.length || parsed.meshTerms.length ? 'success' : 'not_found',
        });
        if (parsed.keywords.length) { keywords.push(...parsed.keywords); sources.push('europepmc'); }
        meshTerms = parsed.meshTerms;
      } catch (error) {
        attempts.push({
          provider: 'europepmc', status: 'failed', durationMs: Date.now() - europeStarted,
          error: invalidResponseError('europepmc', error instanceof Error ? error.message : String(error)),
        });
      }

      const merged = uniqueKeywords(keywords);
      const ran = attempts.filter(attempt => attempt.status !== 'not_requested');
      const hardFailures = ran.filter(attempt => attempt.status === 'failed');
      if (!merged.length) {
        if (ran.length && hardFailures.length === ran.length) return failed(hardFailures[0]!.error!, attempts);
        return notFound(attempts, meshTerms.length ? '未找到作者关键词（只有 MeSH 主题词）' : '未找到作者关键词');
      }
      const provenance = createProvenance({ provider: sources.join('+') || 'keywords', sourceUrl: null, fetchedAt: now(), method: 'api' });
      const candidate: KeywordCandidate = { keywords: merged, meshTerms: uniqueKeywords(meshTerms), provenance, attempts };
      return succeeded(candidate, provenance, attempts);
    },
  };
}
