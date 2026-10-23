import { toProviderError, type ProviderError } from '../contracts/errors.js';
import { isAborted, sleepWithSignal, TaskCancelledError } from './cancellation.js';
import { ProviderFailureError } from './failure.js';

/**
 * 退避重试。
 *
 * 只重试可重试错误（超时、5xx）；429 与 401/403 不重试，身份不匹配也不重试。
 * 取消信号在等待期间生效，立即结束等待。
 */
export interface RetryOptions {
  /** 总尝试次数，含首次。1 表示不重试。 */
  attempts: number;
  baseDelayMs: number;
  maxDelayMs?: number;
  signal?: AbortSignal;
  provider?: string | null;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  onRetry?: (info: { attempt: number; delayMs: number; error: ProviderError }) => void;
}

export function backoffDelay(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const raw = baseDelayMs * 2 ** Math.max(0, attempt - 1);
  return Math.min(raw, maxDelayMs);
}

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const sleep = options.sleep ?? sleepWithSignal;
  const maxDelayMs = options.maxDelayMs ?? 30_000;
  const attempts = Math.max(1, options.attempts);
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (isAborted(options.signal)) throw new TaskCancelledError();
    try {
      return await operation(attempt);
    } catch (error) {
      if (error instanceof TaskCancelledError || isAborted(options.signal)) throw new TaskCancelledError();
      lastError = error;
      const providerError = toProviderError(error, options.provider ?? null);
      const canRetry = providerError.retryable && attempt < attempts;
      if (!canRetry) throw new ProviderFailureError(providerError);
      const delayMs = backoffDelay(attempt, options.baseDelayMs, maxDelayMs);
      options.onRetry?.({ attempt, delayMs, error: providerError });
      await sleep(delayMs, options.signal);
    }
  }
  throw lastError;
}
