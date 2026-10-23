import { redactSecrets, type ErrorCode, type ProviderError } from '../../contracts/errors.js';

/** 本地判定型错误：不是 HTTP 状态码驱动的，需要显式给出 code。 */
export function providerErrorOf(code: ErrorCode, provider: string, message: string): ProviderError {
  return {
    code,
    message: redactSecrets(message).slice(0, 300),
    retryable: false,
    skipProviderForJob: false,
    httpStatus: null,
    provider,
  };
}

export function invalidResponseError(provider: string, message: string): ProviderError {
  return providerErrorOf('invalid_response', provider, message);
}

export function identityMismatchError(provider: string, message: string): ProviderError {
  return providerErrorOf('identity_mismatch', provider, message);
}
