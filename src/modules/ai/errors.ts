import {
  isRetryableCode,
  redactSecrets,
  skipsProviderForJob,
  type ErrorCode,
  type ProviderError,
} from '../../contracts/errors.js';

export interface AiErrorOptions {
  status?: number | null;
  provider?: string | null;
}

/**
 * 统一构造 AI 模块的契约错误。
 *
 * 消息一律先脱敏再截断：服务端回显的密钥样式不得进入错误对象或日志。
 */
export function aiError(code: ErrorCode, message: string, options: AiErrorOptions = {}): ProviderError {
  return {
    code,
    message: redactSecrets(message).slice(0, 300),
    retryable: isRetryableCode(code),
    skipProviderForJob: skipsProviderForJob(code),
    httpStatus: options.status ?? null,
    provider: options.provider ?? null,
  };
}
