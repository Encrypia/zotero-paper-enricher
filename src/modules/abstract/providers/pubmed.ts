import { MIN_ABSTRACT_CHARACTERS } from '../../../contracts/abstract.js';
import { fieldLocator } from '../../../contracts/evidence.js';
import { sleepWithSignal } from '../../../core/cancellation.js';
import { invalidResponseError, ProviderRequestError, requestJson, requestText } from '../http.js';
import { asArray, asRecord, asString } from '../json.js';
import { doisMatch, normalizeDoi } from '../text.js';
import { parsePubmedXml, pubmedAbstractText, type PubmedRecord } from './pubmed-xml.js';
import type { AbstractProvider } from './types.js';

const ID = 'pubmed';
const BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';

export interface PubmedFetchResult {
  searchUrl: string;
  ids: string[];
}

/** esearch：DOI 优先，其次 PMID。 */
export function pubmedSearchTerm(doi: string | null, pmid: string | null): string | null {
  if (doi) return `"${doi}"[doi]`;
  if (pmid && /^\d+$/.test(pmid)) return `${pmid}[uid]`;
  return null;
}

export function pubmedSearchUrl(term: string): string {
  return `${BASE}esearch.fcgi?db=pubmed&term=${encodeURIComponent(term)}&retmode=json&retmax=5`;
}

export function pubmedEfetchUrl(ids: readonly string[]): string {
  return `${BASE}efetch.fcgi?db=pubmed&id=${ids.join(',')}&retmode=xml`;
}

export function parsePubmedIdList(data: unknown): string[] {
  const payload = asRecord(data);
  const result = asRecord(payload?.esearchresult) ?? asRecord(payload);
  return asArray(result?.idlist)
    .map((value) => asString(value))
    .filter((value): value is string => value !== null && /^\d+$/.test(value));
}

export function findPubmedRecord(records: readonly PubmedRecord[], doi: string | null, pmid: string | null): PubmedRecord | null {
  for (const record of records) {
    if (doi && record.dois.some((value) => doisMatch(value, doi))) return record;
  }
  if (pmid) {
    for (const record of records) if (record.pmid === pmid) return record;
  }
  return null;
}

export const pubmedProvider: AbstractProvider = {
  id: ID,
  label: 'PubMed',
  runnableWithoutDoi: false,
  async find({ identity, ctx, http, retry }) {
    const doi = normalizeDoi(identity.doi);
    const pmid = identity.pmid && /^\d+$/.test(identity.pmid.trim()) ? identity.pmid.trim() : null;
    const term = pubmedSearchTerm(doi, pmid);
    if (!term) return { status: 'skipped', reason: '缺少 DOI 与 PMID' };

    const searchUrl = pubmedSearchUrl(term);
    const search = await requestJson(http, searchUrl, { provider: ID }, ctx, retry);
    const ids = parsePubmedIdList(search.data);
    if (!ids.length) return { status: 'not_found', notes: ['PubMed 未检索到该文献'] };

    await (retry.sleep ?? sleepWithSignal)(400, ctx.signal);
    if (ctx.signal.aborted) return { status: 'skipped', reason: '任务已取消' };

    const efetchUrl = pubmedEfetchUrl(ids);
    const response = await requestText(http, efetchUrl, { provider: ID }, ctx, retry);
    const records = parsePubmedXml(response.body);
    if (!records.length) {
      throw new ProviderRequestError(invalidResponseError(ID, 'PubMed 返回了无法解析的 XML'));
    }
    const record = findPubmedRecord(records, doi, pmid);
    if (!record) return { status: 'not_found', notes: ['PubMed 记录与条目 DOI 不一致'] };

    const text = pubmedAbstractText(record.abstractParts);
    if (!text) return { status: 'not_found', notes: ['PubMed 记录无摘要'] };
    if (text.length < MIN_ABSTRACT_CHARACTERS) {
      return { status: 'not_found', notes: [`PubMed 摘要过短（${text.length} 字符）`] };
    }
    return {
      status: 'found',
      text,
      sourceUrl: record.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${record.pmid}/` : efetchUrl,
      method: 'api',
      locator: fieldLocator('abstract'),
      matchedByTitleOnly: false,
      notes: [],
    };
  },
};
