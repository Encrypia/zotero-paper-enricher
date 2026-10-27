import { TaskCancelledError } from '../../core/index.js';
import { createProviderError } from '../../contracts/errors.js';
import { HttpError, type HttpClient, type HttpRequestOptions, type HttpResponse } from '../../contracts/http.js';
import type { RuntimeZotero } from '../runtime.js';

export interface ZoteroHttpClientOptions {
  /** 默认超时；未指定时 30 秒。 */
  defaultTimeoutMs?: number;
  /** 默认响应体上限；未指定时 8 MiB。 */
  defaultMaxBytes?: number;
}

const DEFAULTS: Required<ZoteroHttpClientOptions> = {
  defaultTimeoutMs: 30_000,
  defaultMaxBytes: 8 * 1024 * 1024,
};

/**
 * 重定向与 4xx/5xx 都要拿到原始响应：把 100..599 全部声明为“成功码”，
 * 让 `Zotero.HTTP.request` 不抛错，由模块按 `status` 分类（契约要求）。
 */
const ALL_STATUS_CODES = Array.from({ length: 500 }, (_unused, index) => index + 100);

function headerRecord(response: {
  getResponseHeader?: (name: string) => string | null;
}): Record<string, string> {
  if (!response.getResponseHeader) return {};
  const headers: Record<string, string> = {};
  for (const name of ['content-type', 'content-length', 'retry-after', 'location', 'x-api-pool']) {
    try {
      const value = response.getResponseHeader(name);
      if (value) headers[name] = value;
    } catch {
      // 头部不可读时忽略：模块只把它当辅助信息。
    }
  }
  return headers;
}

function abortError(): Error {
  return new TaskCancelledError();
}

/**
 * 基于 `Zotero.HTTP.request` 的 HttpClient。
 *
 * 行为约定（与契约一致）：
 * - 非 2xx 不抛错，返回原始 `status` / `body`；
 * - 超时、网络错误抛出（模块归类为可重试）；
 * - `signal` 取消时抛 `TaskCancelledError`；`Zotero.HTTP` 不支持取消，
 *   这里用竞速实现“立刻让调用方拿到取消”，底层请求结果丢弃；
 * - `maxBytes` 超限抛 `invalid_response`，避免把大文件读进内存。
 */
export function createZoteroHttpClient(
  zotero: RuntimeZotero,
  options: ZoteroHttpClientOptions = {},
): HttpClient {
  const timeoutMs = options.defaultTimeoutMs ?? DEFAULTS.defaultTimeoutMs;
  const maxBytes = options.defaultMaxBytes ?? DEFAULTS.defaultMaxBytes;

  const send = async (url: string, request: HttpRequestOptions): Promise<HttpResponse> => {
    const http = zotero.HTTP;
    if (!http) throw new Error('Zotero.HTTP 不可用');
    if (request.signal?.aborted) throw abortError();

    const pending = http.request(request.method ?? 'GET', url, {
      responseType: 'text',
      timeout: request.timeoutMs ?? timeoutMs,
      headers: request.headers,
      body: request.body,
      // 让 429/4xx/5xx 也返回响应体，交给调用方分类。
      successCodes: ALL_STATUS_CODES,
      followRedirects: true,
      // 禁用 Zotero 内部的重试与冷却，重试策略由 core 统一控制。
      errorDelayMax: 0,
      noRetryOnThrottle: true,
    });

    const response = request.signal
      ? await Promise.race([
          pending,
          new Promise<never>((_resolve, reject) => {
            request.signal?.addEventListener('abort', () => reject(abortError()), { once: true });
          }),
        ])
      : await pending;

    const body = typeof response.responseText === 'string' ? response.responseText : '';
    const limit = request.maxBytes ?? maxBytes;
    if (body.length > limit) {
      throw new HttpError(
        createProviderError({
          message: `响应体超过上限（${body.length} > ${limit} 字节），已拒绝解析`,
          status: response.status,
        }),
      );
    }
    return {
      status: response.status,
      url: response.responseURL ?? url,
      headers: headerRecord(response),
      body,
    };
  };

  return {
    async request(url, request = {}) {
      return send(url, request);
    },
    async getJson<T>(url: string, request: HttpRequestOptions = {}) {
      const response = await send(url, request);
      try {
        return { data: JSON.parse(response.body) as T, response };
      } catch (error) {
        throw new HttpError(
          createProviderError({
            message: `响应不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
            status: response.status,
          }),
        );
      }
    },
  };
}
