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

/** 取消失败不影响调用方立刻收到取消，因此吞掉异常。 */
function runCancel(cancel: () => void): void {
  try {
    cancel();
  } catch {
    // 忽略：底层请求可能已经结束
  }
}

/**
 * 基于 `Zotero.HTTP.request` 的 HttpClient。
 *
 * 行为约定（与契约一致）：
 * - 非 2xx 不抛错，返回原始 `status` / `body`；
 * - 超时、网络错误抛出（模块归类为可重试）；
 * - `signal` 取消时抛 `TaskCancelledError`，并通过 `cancellerReceiver`
 *   真正中止底层请求（否则请求会一直跑到超时）；
 * - `maxBytes` 超限抛 `invalid_response`，避免把大文件读进内存。
 */
export function createZoteroHttpClient(
  zotero: RuntimeZotero,
  options: ZoteroHttpClientOptions = {},
): HttpClient {
  const timeoutMs = options.defaultTimeoutMs ?? DEFAULTS.defaultTimeoutMs;
  const maxBytes = options.defaultMaxBytes ?? DEFAULTS.defaultMaxBytes;
  // All academic modules share this transport and the task's original signal.
  // A 429 in matching must also stop later citation/abstract requests to that host.
  const stoppedHosts=new WeakMap<AbortSignal,Map<string,Record<string,string>>>();

  const send = async (url: string, request: HttpRequestOptions): Promise<HttpResponse> => {
    const http = zotero.HTTP;
    if (!http) throw new Error('Zotero.HTTP 不可用');
    if (request.signal?.aborted) throw abortError();
    const academicHost=/^https:\/\/(api\.(?:crossref\.org|openalex\.org|semanticscholar\.org))(?::443)?(?:\/|$)/i.exec(url)?.[1]?.toLowerCase();
    const stopped=academicHost&&request.signal?stoppedHosts.get(request.signal)?.get(academicHost):undefined;
    if(stopped)return {status:429,url,headers:stopped,body:'{"error":"source_rate_limited_for_current_task"}'};

    // `Zotero.HTTP.request` 提供 `cancellerReceiver`：拿到它就能真正中止底层 fetch，
    // 这样按「停止」时在途请求会立刻结束，而不是等超时（最长 30 秒）。
    // 它可能在请求已经取消后才被回调，此时要立刻补一次取消。
    let cancelRequest: (() => void) | null = null;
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
      ...(request.signal
        ? {
            cancellerReceiver: (cancel: () => void) => {
              cancelRequest = cancel;
              if (request.signal?.aborted) runCancel(cancel);
            },
          }
        : {}),
    });

    let response: Awaited<typeof pending>;
    if (request.signal) {
      const signal = request.signal;
      response = await new Promise<Awaited<typeof pending>>((resolve, reject) => {
        const onAbort = (): void => {
          if (cancelRequest) runCancel(cancelRequest);
          reject(abortError());
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        pending.then(
          (value) => {
            signal.removeEventListener('abort', onAbort);
            resolve(value);
          },
          (error: unknown) => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
          },
        );
      });
    } else {
      response = await pending;
    }

    if(response.status===429&&academicHost&&request.signal){let hosts=stoppedHosts.get(request.signal);if(!hosts){hosts=new Map();stoppedHosts.set(request.signal,hosts);}const retryAfter=headerRecord(response)['retry-after'];hosts.set(academicHost,retryAfter?{'retry-after':retryAfter}:{});}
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
