import type { AffiliationRecord } from '../../../contracts/affiliation.js';
import type { JobContext } from '../../../contracts/jobs.js';
import type { WorkIdentity } from '../../../contracts/identity.js';
import type { HttpClient } from '../../../contracts/http.js';
import {
  extractByPath,
  validateCustomHttpSource,
  type CustomHttpSource,
  type ProviderSetting,
} from '../../../contracts/settings.js';
import { TaskCancelledError, sleepWithSignal } from '../../../core/cancellation.js';
import { englishCountryName } from '../country.js';
import { requestSourceJson } from '../providers/source-auth.js';
import type { PdfTextSource, RetryOptions } from '../deps.js';
import {
  invalidResponseError,
  ProviderIdentityMismatchError,
  ProviderRequestError,
  requestJson,
  requestText,
} from '../http.js';
import { asArray, asBooleanOrNull, asRecord, asString } from '../json.js';
import { buildCustomSourceUrl, resolveHeaders } from '../providers/custom-http.js';
import {
  findPubmedRecord,
  parsePubmedIdList,
  pubmedEfetchUrl,
  pubmedSearchTerm,
  pubmedSearchUrl,
} from '../providers/pubmed.js';
import { parsePubmedXml } from '../providers/pubmed-xml.js';
import { normalizeDoi } from '../text.js';
import { openAlexWorkUrl } from '../providers/openalex.js';
import { providerProvenance } from '../providers/types.js';
import { institutionsFromPdfFirstPage, parseAffiliation } from './parse.js';

export interface AffiliationProviderArgs {
  identity: WorkIdentity;
  ctx: JobContext;
  http: HttpClient;
  retry: RetryOptions;
  pdfText: PdfTextSource | null;
  setting: ProviderSetting;
  /** 自定义来源的完整配置；内置来源为 null。 */
  custom: CustomHttpSource | null;
  /** 已从安全存储取出的凭据；只进请求头，不写日志。 */
  credential: string | null;
}

export type AffiliationProviderOutcome =
  | { status: 'found'; records: AffiliationRecord[]; sourceUrl: string | null; notes: string[] }
  | { status: 'not_found'; notes: string[] }
  | { status: 'skipped'; reason: string };

export interface AffiliationProvider {
  id: string;
  label: string;
  find(args: AffiliationProviderArgs): Promise<AffiliationProviderOutcome>;
}

const PARSED_NAME_NOTE = '机构名由来源地址串解析';

function makeRecord(input: {
  institutionName: string;
  rorId: string | null;
  countryCode: string | null;
  countryName: string | null;
  rawText: string | null;
  isCorresponding: boolean | null;
  provider: string;
  sourceUrl: string | null;
  method: string;
  note: string | null;
  ctx: JobContext;
}): AffiliationRecord {
  return {
    institutionName: input.institutionName.trim(),
    rorId: input.rorId,
    countryCode: input.countryCode ? input.countryCode.toUpperCase() : null,
    countryName: input.countryName,
    rawText: input.rawText,
    isCorresponding: input.isCorresponding,
    provenance: providerProvenance(input.provider, input.sourceUrl, input.method, input.ctx, input.note),
  };
}

/** OpenAlex authorships[].institutions → 记录；无 institutions 时退回 raw_affiliation_strings。 */
export function openAlexAffiliationRecords(
  work: Record<string, unknown>,
  ctx: JobContext,
  sourceUrl: string | null,
): AffiliationRecord[] {
  const records: AffiliationRecord[] = [];
  for (const entry of asArray(work.authorships)) {
    const authorship = asRecord(entry);
    if (!authorship) continue;
    const rawStrings = asArray(authorship.raw_affiliation_strings)
      .map((value) => asString(value))
      .filter((value): value is string => Boolean(value && value.trim()));
    const rawText = rawStrings[0] ?? asString(authorship.raw_affiliation_string);
    const isCorresponding = asBooleanOrNull(authorship.is_corresponding);
    const institutions = asArray(authorship.institutions)
      .map((value) => asRecord(value))
      .filter((value): value is Record<string, unknown> => value !== null);
    if (institutions.length) {
      for (const institution of institutions) {
        const name = asString(institution.display_name)?.trim();
        if (!name) continue;
        const countryCode = asString(institution.country_code);
        records.push(
          makeRecord({
            institutionName: name,
            rorId: asString(institution.ror) ?? asString(institution.id),
            countryCode,
            countryName: countryCode ? englishCountryName(countryCode) : null,
            rawText,
            isCorresponding,
            provider: 'openalex',
            sourceUrl,
            method: 'api',
            note: null,
            ctx,
          }),
        );
      }
      continue;
    }
    if (!rawText) continue;
    const parsed = parseAffiliation(rawText);
    if (!parsed) continue;
    records.push(
      makeRecord({
        institutionName: parsed.institutionName,
        rorId: null,
        countryCode: parsed.countryCode,
        countryName: parsed.countryName,
        rawText,
        isCorresponding,
        provider: 'openalex',
        sourceUrl,
        method: 'api',
        note: PARSED_NAME_NOTE,
        ctx,
      }),
    );
  }
  return records;
}

export const openAlexAffiliationProvider: AffiliationProvider = {
  id: 'openalex',
  label: 'OpenAlex',
  async find({ identity, ctx, http, retry, credential }) {
    const url = openAlexWorkUrl(identity, 'id,doi,authorships');
    if (!url) return { status: 'skipped', reason: '缺少 DOI 与 OpenAlex 标识' };
    const { data } = await requestSourceJson(http,url,'openalex',credential,ctx,retry);
    const work = asRecord(data);
    if (!work) throw new ProviderRequestError(invalidResponseError('openalex', 'OpenAlex 响应不是对象'));
    const expected = normalizeDoi(identity.doi);
    const returned = normalizeDoi(work.doi);
    if (expected && returned && expected !== returned) {
      throw new ProviderIdentityMismatchError('openalex', `OpenAlex 返回的 DOI 与条目不一致（${returned}）`);
    }
    const records = openAlexAffiliationRecords(work, ctx, url);
    if (!records.length) return { status: 'not_found', notes: ['OpenAlex 记录无作者机构'] };
    return { status: 'found', records, sourceUrl: url, notes: [] };
  },
};

/** Crossref author[].affiliation[].name → 记录。 */
export function crossrefAffiliationRecords(
  message: Record<string, unknown>,
  ctx: JobContext,
  sourceUrl: string | null,
): AffiliationRecord[] {
  const records: AffiliationRecord[] = [];
  for (const entry of asArray(message.author)) {
    const author = asRecord(entry);
    if (!author) continue;
    for (const affiliationEntry of asArray(author.affiliation)) {
      const rawText = asString(asRecord(affiliationEntry)?.name);
      if (!rawText || !rawText.trim()) continue;
      const parsed = parseAffiliation(rawText);
      if (!parsed) continue;
      records.push(
        makeRecord({
          institutionName: parsed.institutionName,
          rorId: null,
          countryCode: parsed.countryCode,
          countryName: parsed.countryName,
          rawText,
          isCorresponding: null,
          provider: 'crossref',
          sourceUrl,
          method: 'api',
          note: PARSED_NAME_NOTE,
          ctx,
        }),
      );
    }
  }
  return records;
}

export const crossrefAffiliationProvider: AffiliationProvider = {
  id: 'crossref',
  label: 'Crossref',
  async find({ identity, ctx, http, retry, credential }) {
    const doi = normalizeDoi(identity.doi);
    if (!doi) return { status: 'skipped', reason: '缺少 DOI' };
    const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
    const { data } = await requestSourceJson(http,url,'crossref',credential,ctx,retry);
    const message = asRecord(asRecord(data)?.message);
    if (!message) throw new ProviderRequestError(invalidResponseError('crossref', 'Crossref 响应缺少 message'));
    const returned = normalizeDoi(message.DOI);
    if (returned && returned !== doi) {
      throw new ProviderIdentityMismatchError('crossref', `Crossref 返回的 DOI 与条目不一致（${returned}）`);
    }
    const records = crossrefAffiliationRecords(message, ctx, url);
    if (!records.length) return { status: 'not_found', notes: ['Crossref 记录无作者机构'] };
    return { status: 'found', records, sourceUrl: url, notes: [] };
  },
};

/** PubMed AffiliationInfo → 记录；XML 不含国家级结构化字段，国家靠地址串识别。 */
export function pubmedAffiliationRecords(
  affiliations: readonly string[],
  ctx: JobContext,
  sourceUrl: string | null,
): AffiliationRecord[] {
  const records: AffiliationRecord[] = [];
  for (const rawText of affiliations) {
    const parsed = parseAffiliation(rawText);
    if (!parsed) continue;
    records.push(
      makeRecord({
        institutionName: parsed.institutionName,
        rorId: null,
        countryCode: parsed.countryCode,
        countryName: parsed.countryName,
        rawText,
        isCorresponding: null,
        provider: 'pubmed',
        sourceUrl,
        method: 'api',
        note: PARSED_NAME_NOTE,
        ctx,
      }),
    );
  }
  return records;
}

export const pubmedAffiliationProvider: AffiliationProvider = {
  id: 'pubmed',
  label: 'PubMed',
  async find({ identity, ctx, http, retry }) {
    const doi = normalizeDoi(identity.doi);
    const pmid = identity.pmid && /^\d+$/.test(identity.pmid.trim()) ? identity.pmid.trim() : null;
    const term = pubmedSearchTerm(doi, pmid);
    if (!term) return { status: 'skipped', reason: '缺少 DOI 与 PMID' };
    const searchUrl = pubmedSearchUrl(term);
    const search = await requestJson(http, searchUrl, { provider: 'pubmed' }, ctx, retry);
    const ids = parsePubmedIdList(search.data);
    if (!ids.length) return { status: 'not_found', notes: ['PubMed 未检索到该文献'] };
    await (retry.sleep ?? sleepWithSignal)(400, ctx.signal);
    if (ctx.signal.aborted) throw new TaskCancelledError();
    const efetchUrl = pubmedEfetchUrl(ids);
    const response = await requestText(http, efetchUrl, { provider: 'pubmed' }, ctx, retry);
    const parsedRecords = parsePubmedXml(response.body);
    if (!parsedRecords.length) {
      throw new ProviderRequestError(invalidResponseError('pubmed', 'PubMed 返回了无法解析的 XML'));
    }
    const record = findPubmedRecord(parsedRecords, doi, pmid);
    if (!record) return { status: 'not_found', notes: ['PubMed 记录与条目 DOI 不一致'] };
    const sourceUrl = record.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${record.pmid}/` : efetchUrl;
    const records = pubmedAffiliationRecords(record.affiliations, ctx, sourceUrl);
    if (!records.length) return { status: 'not_found', notes: ['PubMed 记录无作者单位'] };
    return { status: 'found', records, sourceUrl, notes: [] };
  },
};

const PDF_AFFILIATION_NOTE = '机构来自 PDF 首页文本，解析为启发式结果，请核对';

export const pdfAffiliationProvider: AffiliationProvider = {
  id: 'local_pdf',
  label: 'PDF 首页',
  async find({ identity, ctx, pdfText }) {
    if (!identity.item) return { status: 'skipped', reason: '没有库内条目，无法读取附件' };
    if (!pdfText) return { status: 'skipped', reason: '未接入全文抽取服务' };
    const extracted = await pdfText.readFirstPages(identity.item, 1, ctx);
    if (extracted.status === 'cancelled') throw new TaskCancelledError();
    if (extracted.status === 'failed') {
      throw new ProviderRequestError(
        extracted.error ?? invalidResponseError('local_pdf', '读取 PDF 首页失败'),
      );
    }
    const value = extracted.value;
    if (!value) return { status: 'not_found', notes: [extracted.note ?? '未能读取 PDF 首页'] };
    if (value.ocrRequired) return { status: 'not_found', notes: ['PDF 没有文本层（扫描件），无法读取机构'] };
    const text = value.fragments.map((fragment) => fragment.text).join('\n');
    const names = institutionsFromPdfFirstPage(text);
    if (!names.length) return { status: 'not_found', notes: ['PDF 首页未识别出机构行'] };
    const records = names.map((name) => {
      const parsed = parseAffiliation(name);
      return makeRecord({
        institutionName: parsed?.institutionName ?? name,
        rorId: null,
        countryCode: parsed?.countryCode ?? null,
        countryName: parsed?.countryName ?? null,
        rawText: name,
        isCorresponding: null,
        provider: 'local_pdf',
        sourceUrl: null,
        method: 'pdf',
        note: PDF_AFFILIATION_NOTE,
        ctx,
      });
    });
    return { status: 'found', records, sourceUrl: null, notes: [PDF_AFFILIATION_NOTE] };
  },
};

const BUILTIN: readonly AffiliationProvider[] = [
  openAlexAffiliationProvider,
  pubmedAffiliationProvider,
  crossrefAffiliationProvider,
  pdfAffiliationProvider,
];

export function findAffiliationProvider(id: string): AffiliationProvider | null {
  const canonical=id==='pdf_first_page'?'local_pdf':id;
  return BUILTIN.find((provider) => provider.id === canonical) ?? null;
}

/**
 * 自定义机构来源：responsePath 可以指向单个字符串或字符串数组。
 * 每个字符串按地址串解析机构与国家；不做任意代码执行，只做路径取值。
 */
export function createCustomAffiliationProvider(source: CustomHttpSource): AffiliationProvider {
  return {
    id: source.id,
    label: source.label,
    async find({ identity, ctx, http, retry, credential }) {
      const issues = validateCustomHttpSource(source);
      if (issues.length) {
        throw new ProviderRequestError(invalidResponseError(source.id, `自定义来源配置无效：${issues.join('；')}`));
      }
      const target = buildCustomSourceUrl(source, identity);
      if (target.problem) throw new ProviderRequestError(invalidResponseError(source.id, target.problem));
      if (!target.url) return { status: 'skipped', reason: `URL 模板缺少字段：${target.missing.join('、')}` };
      const headers = resolveHeaders(source.headers, credential, source.id);
      const { data } = await requestJson(
        http,
        target.url,
        { provider: source.id, method: source.method, headers, timeoutMs: source.timeoutMs },
        ctx,
        retry,
      );
      const extracted = extractByPath(data, source.responsePath);
      const rawValues = Array.isArray(extracted) ? extracted : [extracted];
      const records: AffiliationRecord[] = [];
      for (const raw of rawValues) {
        const text = asString(raw);
        if (!text || !text.trim()) continue;
        const parsed = parseAffiliation(text);
        if (!parsed) continue;
        records.push(
          makeRecord({
            institutionName: parsed.institutionName,
            rorId: null,
            countryCode: parsed.countryCode,
            countryName: parsed.countryName,
            rawText: text,
            isCorresponding: null,
            provider: source.id,
            sourceUrl: target.url,
            method: 'custom-http',
            note: PARSED_NAME_NOTE,
            ctx,
          }),
        );
      }
      if (!records.length) {
        return { status: 'not_found', notes: [`响应字段 ${source.responsePath} 没有可解析的机构`] };
      }
      return { status: 'found', records, sourceUrl: target.url, notes: [] };
    },
  };
}
