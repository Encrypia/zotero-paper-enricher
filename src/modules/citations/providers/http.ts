import type { HttpClient, HttpRequestOptions } from '../../../contracts/http.js';
import { ProviderFailureError } from '../../../core/failure.js';
import { citationError, citationHttpError } from '../errors.js';

/**
 * 请求入口：非 2xx 一律转成契约错误，交给 service 判定重试或跳过。
 * 不用 HttpClient.getJson() 是为了在解析失败时明确给出 invalid_response。
 */
export async function requestJson(
  http: HttpClient,
  url: string,
  options: HttpRequestOptions,
  provider: string,
): Promise<unknown> {
  const response = await http.request(url, options);
  if (response.status < 200 || response.status >= 300) {
    throw new ProviderFailureError(citationHttpError(response.status, provider));
  }
  try {
    return JSON.parse(response.body) as unknown;
  } catch {
    throw new ProviderFailureError(
      citationError('invalid_response', '响应不是有效 JSON', provider, response.status),
    );
  }
}

/** 路径编码：保留 `doi:`/`DOI:` 前缀与斜杠（官方示例形式），只转义空格等不安全字符。 */
export function encodePath(value: string): string {
  return encodeURI(value.trim());
}

/** 去掉地址中的密钥类查询参数，供 provenance 与日志使用。 */
export function stripUrlSecrets(url: string): string {
  try {
    const parsed = new URL(url);
    for (const name of ['api_key', 'apikey', 'access_token', 'token', 'key']) {
      parsed.searchParams.delete(name);
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}
