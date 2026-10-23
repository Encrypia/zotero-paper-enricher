import { createProviderError, toProviderError, type ProviderError } from '../../contracts/errors.js';
import { isSuccessStatus, type HttpClient, type HttpRequestOptions, type HttpResponse } from '../../contracts/http.js';
import type { JobContext } from '../../contracts/jobs.js';
import { sleepWithSignal, TaskCancelledError } from '../../core/cancellation.js';

/**
 * 来源请求的统一包装。
 *
 * 契约：HttpClient 对非 2xx 不抛错，由模块按状态码分类；这里把状态码转成 ProviderError，
 * 并只对 timeout / 5xx 重试一次（429、401/403 不重试，直接交给调用方决定是否跳过来源）。
 */

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface RetryPolicy {
  /** 总请求次数，含首次；默认 2（即重试一次）。 */
  attempts?: number;
  /** 两次请求之间的等待毫秒数。 */
  delayMs?: number;
  sleep?: SleepFn;
}

export interface ProviderRequestOptions extends HttpRequestOptions {
  provider: string;
}

export class ProviderRequestError extends Error {
  readonly providerError: ProviderError;

  constructor(providerError: ProviderError) {
    super(providerError.message);
    this.name = 'ProviderRequestError';
    this.providerError = providerError;
  }
}

export class ProviderIdentityMismatchError extends Error {
  readonly providerError: ProviderError;

  constructor(provider: string, message: string) {
    const providerError = createProviderError({ identityMismatch: true, message, provider });
    super(providerError.message);
    this.name = 'ProviderIdentityMismatchError';
    this.providerError = providerError;
  }
}

/** 构造 invalid_response：仍走 createProviderError 以复用脱敏与截断。 */
export function invalidResponseError(provider: string, message: string): ProviderError {
  const base = createProviderError({ message, provider });
  return { ...base, code: 'invalid_response', retryable: false, skipProviderForJob: false };
}

export function unsupportedError(provider: string, message: string): ProviderError {
  const base = createProviderError({ message, provider });
  return { ...base, code: 'unsupported', retryable: false, skipProviderForJob: false };
}

/** 缺少凭据按拒绝访问处理：本批次不再重试该来源，并提示配置凭据。 */
export function accessDeniedError(provider: string, message: string): ProviderError {
  const base = createProviderError({ message, provider });
  return { ...base, code: 'access_denied', retryable: false, skipProviderForJob: true };
}

function bodySnippet(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > 160 ? `${flat.slice(0, 160)}…` : flat;
}

/** 发起一次请求并对失败分类；非 2xx 一律抛 ProviderRequestError。 */
export async function requestText(
  http: HttpClient,
  url: string,
  options: ProviderRequestOptions,
  ctx: JobContext,
  policy: RetryPolicy = {},
): Promise<HttpResponse> {
  const attempts = Math.max(1, policy.attempts ?? 2);
  const delayMs = Math.max(0, policy.delayMs ?? 1200);
  const sleep = policy.sleep ?? sleepWithSignal;
  let lastError: ProviderError | null = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (ctx.signal.aborted) throw new TaskCancelledError();
    try {
      const response = await http.request(url, {
        method: options.method ?? 'GET',
        headers: options.headers,
        body: options.body,
        timeoutMs: options.timeoutMs,
        signal: options.signal ?? ctx.signal,
        maxBytes: options.maxBytes,
      });
      if (isSuccessStatus(response.status)) return response;
      throw new ProviderRequestError(
        createProviderError({
          status: response.status,
          message: `HTTP ${response.status}${bodySnippet(response.body) ? `：${bodySnippet(response.body)}` : ''}`,
          provider: options.provider,
        }),
      );
    } catch (error) {
      if (error instanceof TaskCancelledError) throw error;
      if (ctx.signal.aborted) throw new TaskCancelledError();
      const providerError =
        error instanceof ProviderRequestError ? error.providerError : toProviderError(error, options.provider);
      lastError = providerError;
      if (!providerError.retryable || attempt >= attempts) {
        throw new ProviderRequestError(providerError);
      }
      await sleep(delayMs * attempt, ctx.signal);
    }
  }
  throw new ProviderRequestError(
    lastError ?? createProviderError({ message: '来源请求失败', provider: options.provider }),
  );
}

/** JSON 版本：非 JSON 或解析失败都归为 invalid_response。 */
export async function requestJson(
  http: HttpClient,
  url: string,
  options: ProviderRequestOptions,
  ctx: JobContext,
  policy: RetryPolicy = {},
): Promise<{ data: unknown; response: HttpResponse }> {
  const response = await requestText(
    http,
    url,
    { ...options, headers: { Accept: 'application/json', ...(options.headers ?? {}) } },
    ctx,
    policy,
  );
  try {
    return { data: JSON.parse(response.body) as unknown, response };
  } catch {
    throw new ProviderRequestError(invalidResponseError(options.provider, '来源返回的不是有效 JSON'));
  }
}

/**
 * 同一任务内的来源跳过名单。
 *
 * 429 / 403 命中后当前批次不再请求该来源；换新任务（新的 jobId）时自动失效。
 */
export interface ProviderSkipList {
  isSkipped(jobId: string, provider: string): boolean;
  skip(jobId: string, provider: string, reason: string): void;
  reasonFor(jobId: string, provider: string): string | null;
  clear(jobId?: string): void;
}

export function createProviderSkipList(): ProviderSkipList {
  const byJob = new Map<string, Map<string, string>>();
  return {
    isSkipped(jobId, provider) {
      return byJob.get(jobId)?.has(provider) ?? false;
    },
    skip(jobId, provider, reason) {
      const bucket = byJob.get(jobId) ?? new Map<string, string>();
      bucket.set(provider, reason);
      byJob.set(jobId, bucket);
    },
    reasonFor(jobId, provider) {
      return byJob.get(jobId)?.get(provider) ?? null;
    },
    clear(jobId) {
      if (jobId === undefined) byJob.clear();
      else byJob.delete(jobId);
    },
  };
}
