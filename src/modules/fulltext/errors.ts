import { createProviderError, isRetryableCode, redactSecrets, skipsProviderForJob } from '../../contracts/errors.js';
import type { ErrorCode, ProviderError } from '../../contracts/errors.js';

/**
 * 模块内错误归一：适配器只抛出可分类的原始错误，错误码集中在这里生成，
 * 避免各 provider 各自拼文案或把网络问题写成 unknown。
 */
export type FetchFailureReason = 'timeout' | 'network' | 'too_large' | 'aborted';

export class FulltextFetchError extends Error {
  readonly reason: FetchFailureReason;
  readonly httpStatus: number | null;

  constructor(reason: FetchFailureReason, message: string, httpStatus: number | null = null) {
    super(message);
    this.name = 'FulltextFetchError';
    this.reason = reason;
    this.httpStatus = httpStatus;
  }
}

/** 直接按错误码构造契约错误；createProviderError 只能从状态码/文本推断，覆盖不到 too_large。 */
export function moduleProviderError(
  code: ErrorCode,
  message: string,
  provider: string | null,
  httpStatus: number | null = null,
): ProviderError {
  return {
    code,
    message: redactSecrets(message).slice(0, 300),
    retryable: isRetryableCode(code),
    skipProviderForJob: skipsProviderForJob(code),
    httpStatus,
    provider,
  };
}

const ABORTED_NAMES: readonly string[] = ['AbortError', 'TaskCancelledError'];

/** 把适配器抛出的任意错误映射成契约错误；取消优先于一切。 */
export function errorFromUnknown(
  error: unknown,
  provider: string | null,
  options: { cancelled?: boolean } = {},
): ProviderError {
  if (options.cancelled) return moduleProviderError('cancelled', '任务已取消', provider);

  const name = (error as { name?: string } | null)?.name ?? '';
  if (ABORTED_NAMES.includes(name)) return moduleProviderError('cancelled', '任务已取消', provider);

  if (error instanceof FulltextFetchError) {
    if (error.reason === 'aborted') return moduleProviderError('cancelled', '任务已取消', provider);
    if (error.reason === 'timeout') {
      return moduleProviderError('network_timeout', error.message, provider, error.httpStatus ?? 408);
    }
    if (error.reason === 'too_large') {
      return moduleProviderError('invalid_response', error.message, provider, error.httpStatus);
    }
    return createProviderError({
      status: error.httpStatus,
      message: error.message,
      provider,
    });
  }

  const status = (error as { status?: number } | null)?.status ?? null;
  const message = (error as { message?: string } | null)?.message ?? (typeof error === 'string' ? error : '未知错误');
  return createProviderError({ status, message, provider });
}
