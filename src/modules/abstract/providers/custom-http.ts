import { MIN_ABSTRACT_CHARACTERS } from '../../../contracts/abstract.js';
import { hasStrongIdentifier, type WorkIdentity } from '../../../contracts/identity.js';
import {
  extractByPath,
  fillUrlTemplate,
  validateCustomHttpSource,
  type CustomHttpSource,
} from '../../../contracts/settings.js';
import { validateCustomSourceUrl } from '../../../contracts/http.js';
import {
  accessDeniedError,
  invalidResponseError,
  ProviderRequestError,
  requestJson,
} from '../http.js';
import { cleanMarkup, normalizeDoi } from '../text.js';
import type { AbstractProvider, AbstractProviderArgs, ProviderTextOutcome } from './types.js';

const CREDENTIAL_PLACEHOLDER = '$credential';

/** 模板占位符取值；null/空串都会让 fillUrlTemplate 报告缺失。 */
export function placeholderValues(identity: WorkIdentity): Record<string, string | null> {
  return {
    doi: normalizeDoi(identity.doi),
    pmid: identity.pmid,
    arxiv: identity.arxivId,
    openalex: identity.openAlexId,
    title: identity.title,
    issn: identity.journal.issn ?? identity.journal.issnL,
    year: identity.year === null ? null : String(identity.year),
  };
}

/**
 * 请求头解析：字面量原样使用，`$credential` 换成安全存储里的值。
 * 缺凭据时抛 access_denied，保证不会发不带凭据的请求，也不会把密钥写进日志。
 */
export function resolveHeaders(
  headers: Record<string, string>,
  credential: string | null,
  provider: string,
): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (!value.includes(CREDENTIAL_PLACEHOLDER)) {
      resolved[name] = value;
      continue;
    }
    if (!credential) {
      throw new ProviderRequestError(accessDeniedError(provider, `请求头 ${name} 需要凭据，但未配置`));
    }
    resolved[name] = value.split(CREDENTIAL_PLACEHOLDER).join(credential);
  }
  return resolved;
}

export interface CustomSourceUrls {
  url: string | null;
  missing: string[];
  problem: string | null;
}

/** 按身份字段填充 URL 模板；协议必须是 https，且不能内嵌凭据。 */
export function buildCustomSourceUrl(source: CustomHttpSource, identity: WorkIdentity): CustomSourceUrls {
  const { url, missing } = fillUrlTemplate(source.urlTemplate, placeholderValues(identity));
  if (missing.length) return { url: null, missing, problem: null };
  const issues = validateCustomSourceUrl(url);
  if (issues.length) return { url: null, missing: [], problem: issues.join('；') };
  return { url, missing: [], problem: null };
}

async function findWithCustomSource(args: AbstractProviderArgs, source: CustomHttpSource): Promise<ProviderTextOutcome> {
  const { identity, ctx, http, retry, credential } = args;
  const target = buildCustomSourceUrl(source, identity);
  if (target.problem) throw new ProviderRequestError(invalidResponseError(source.id, target.problem));
  if (!target.url) {
    return { status: 'skipped', reason: `URL 模板缺少字段：${target.missing.join('、')}` };
  }
  const headers = resolveHeaders(source.headers, credential, source.id);
  const { data } = await requestJson(
    http,
    target.url,
    { provider: source.id, method: source.method, headers, timeoutMs: source.timeoutMs },
    ctx,
    retry,
  );
  const extracted = extractByPath(data, source.responsePath);
  const text = cleanMarkup(extracted);
  if (!text) return { status: 'not_found', notes: [`响应字段 ${source.responsePath} 没有可读文本`] };
  if (text.length < MIN_ABSTRACT_CHARACTERS) {
    return { status: 'not_found', notes: [`自定义来源摘要过短（${text.length} 字符）`] };
  }
  const usedTitle = !hasStrongIdentifier(identity) && placeholderValues(identity).doi === null;
  return {
    status: 'found',
    text,
    sourceUrl: target.url,
    method: 'custom-http',
    locator: null,
    matchedByTitleOnly: usedTitle,
    notes: usedTitle ? ['该来源仅按题名查询，无法核对身份，需人工复核'] : [],
  };
}

/** 自定义来源的 AbstractProvider 包装；配置不合法时在 find 内明确报错。 */
export function createCustomAbstractProvider(source: CustomHttpSource): AbstractProvider {
  return {
    id: source.id,
    label: source.label,
    runnableWithoutDoi: true,
    async find(args) {
      const issues = validateCustomHttpSource(source);
      if (issues.length) {
        throw new ProviderRequestError(invalidResponseError(source.id, `自定义来源配置无效：${issues.join('；')}`));
      }
      return findWithCustomSource(args, source);
    },
  };
}
