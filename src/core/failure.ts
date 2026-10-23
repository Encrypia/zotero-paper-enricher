import { toProviderError, type ProviderError } from '../contracts/errors.js';

/**
 * 携带契约错误的异常包装。
 * 保持 Error 语义（可堆栈、可 instanceof），同时把 ProviderError 传上去。
 */
export class ProviderFailureError extends Error {
  readonly providerError: ProviderError;

  constructor(providerError: ProviderError) {
    super(providerError.message);
    this.name = 'ProviderFailureError';
    this.providerError = providerError;
  }
}

/** 把任意异常转成契约错误；已经是契约错误时原样返回。 */
export function failureFrom(error: unknown, provider: string | null = null): ProviderError {
  if (error instanceof ProviderFailureError) return error.providerError;
  return toProviderError(error, provider);
}
