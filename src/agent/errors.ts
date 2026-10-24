import type { AgentError, AgentErrorCode } from '../contracts/agent.js';
import { redactSecrets } from '../contracts/errors.js';
import type { ProviderError } from '../contracts/errors.js';

/**
 * Agent 协议错误的构造与归一。
 *
 * 约定：
 * - 错误消息必须是可展示的中文说明，且不得包含密钥、全文或内部堆栈；
 * - 所有面向外部客户端的错误都以 `AgentError` 结构表达，JSON-RPC 层只做包装；
 * - 未预期的异常统一归一为 `internal`/`retryable=false`，避免把堆栈泄露给客户端。
 */

const RETRYABLE_BY_DEFAULT: Readonly<Record<AgentErrorCode, boolean>> = {
  protocol_mismatch: false,
  unauthenticated: false,
  unauthorized: false,
  not_ready: true,
  invalid_request: false,
  not_found: false,
  conflict: false,
  rate_limited: true,
  internal: false,
};

export function agentError(
  code: AgentErrorCode,
  message: string,
  options: { retryable?: boolean; details?: Record<string, unknown> | null } = {},
): AgentError {
  return {
    code,
    message: redactSecrets(message).slice(0, 300),
    retryable: options.retryable ?? RETRYABLE_BY_DEFAULT[code],
    details: options.details ?? null,
  };
}

/** 携带结构化协议错误的异常。AgentSurface 的方法抛出它，由协议层转成 AgentError。 */
export class AgentRequestError extends Error {
  readonly agentError: AgentError;

  constructor(error: AgentError) {
    super(error.message);
    this.name = 'AgentRequestError';
    this.agentError = error;
  }
}

export function requestError(
  code: AgentErrorCode,
  message: string,
  options: { retryable?: boolean; details?: Record<string, unknown> | null } = {},
): AgentRequestError {
  return new AgentRequestError(agentError(code, message, options));
}

export function invalidRequest(message: string, details: Record<string, unknown> | null = null): AgentRequestError {
  return requestError('invalid_request', message, { details });
}

export function notReady(message: string, details: Record<string, unknown> | null = null): AgentRequestError {
  return requestError('not_ready', message, { details });
}

export function unauthenticated(message = '未提供有效凭据，请先配对'): AgentRequestError {
  return requestError('unauthenticated', message);
}

export function unauthorized(message: string, details: Record<string, unknown> | null = null): AgentRequestError {
  return requestError('unauthorized', message, { details });
}

export function conflict(message: string, details: Record<string, unknown> | null = null): AgentRequestError {
  return requestError('conflict', message, { details });
}

export function notFoundRequest(message: string, details: Record<string, unknown> | null = null): AgentRequestError {
  return requestError('not_found', message, { details });
}

export function protocolMismatch(
  message: string,
  details: Record<string, unknown> | null = null,
): AgentRequestError {
  return requestError('protocol_mismatch', message, { details });
}

/** 审计写入失败：不能静默降级，由调用方决定阻止写入还是记录待核查。 */
export class AgentAuditWriteError extends Error {
  readonly failure: unknown;

  constructor(message: string, failure: unknown = null) {
    super(message);
    this.name = 'AgentAuditWriteError';
    this.failure = failure;
  }
}

/** 把任意异常归一成 AgentError；已是 AgentRequestError 时保留原始结构与错误码。 */
/**
 * 归一化任意抛出物为可展示的错误消息。
 *
 * Gecko 的 API 抛出的常是 `nsIException`/跨 compartment 对象，`instanceof Error` 为 false，
 * 直接取 message 会退化成"未知错误"，导致无法定位。这里按多种形状提取。
 */
export function describeThrown(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const record = error as { message?: unknown; name?: unknown; result?: unknown; toString?: () => string };
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
    if (typeof record.name === 'string' && record.name.trim()) return record.name.trim();
    if (typeof record.toString === 'function') {
      const text = record.toString();
      if (text && text !== '[object Object]') return text;
    }
  }
  return '未知错误';
}

export function toAgentError(error: unknown): AgentError {
  if (error instanceof AgentRequestError) return error.agentError;
  if (error instanceof AgentAuditWriteError) {
    return agentError('internal', error.message, { details: { audit: 'unavailable' } });
  }
  return agentError('internal', describeThrown(error));
}

/** 权限检查结果断言：无错误时放行，有错误时抛出。 */
export function assertAgentAllowed(error: AgentError | null): void {
  if (error) throw new AgentRequestError(error);
}

/**
 * Provider 错误 → 协议错误。
 *
 * 用于把业务侧失败（例如补缺来源全部失败）表达成 Agent 可读的结构；
 * 注意：条目级失败保留在任务结果里，不升级成协议错误。
 */
export function providerErrorToAgentError(error: ProviderError): AgentError {
  switch (error.code) {
    case 'rate_limited':
      return agentError('rate_limited', error.message, {
        retryable: true,
        details: { provider: error.provider },
      });
    case 'access_denied':
      return agentError('unauthorized', error.message, { details: { provider: error.provider } });
    case 'not_found':
      return agentError('not_found', error.message, { details: { provider: error.provider } });
    case 'unsupported':
      return agentError('not_ready', error.message, { details: { provider: error.provider } });
    case 'network_timeout':
    case 'server_error':
      return agentError('internal', error.message, {
        retryable: true,
        details: { provider: error.provider },
      });
    default:
      return agentError('internal', error.message, { details: { provider: error.provider } });
  }
}
