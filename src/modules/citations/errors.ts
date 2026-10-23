import {
  classifyErrorCode,
  isRetryableCode,
  redactSecrets,
  skipsProviderForJob,
  type ErrorCode,
  type ProviderError,
} from '../../contracts/errors.js';

/**
 * 生成符合契约的错误对象。
 * createProviderError() 只能按状态码/文本推断错误码，这里需要显式指定 invalid_response 等。
 */
export function citationError(
  code: ErrorCode,
  message: string,
  provider: string,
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

/** HTTP 状态 → 契约错误；未识别状态按 invalid_response 处理（不重试）。 */
export function citationHttpError(status: number, provider: string, note?: string): ProviderError {
  const classified = classifyErrorCode({ status });
  const code: ErrorCode = classified === 'unknown' ? 'invalid_response' : classified;
  const suffix = note ? `：${note}` : '';
  return citationError(code, `HTTP ${status}${suffix}`, provider, status);
}
