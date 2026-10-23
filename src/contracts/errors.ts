/**
 * 统一错误分类。
 *
 * 0.1.6 的既有行为在此固化为契约：
 * - 超时与 502/503/504 属于可重试错误，同一任务内最多重试一次；
 * - 429 不重试，并在当前批次跳过该来源，后续新批次可再试；
 * - 401/403 视为拒绝访问，当前批次不再尝试该来源；
 * - 身份不匹配（DOI 不一致）不是网络错误，必须单独分类，禁止当作可重试问题。
 */
export const ERROR_CODES = [
  'network_timeout',
  'server_error',
  'rate_limited',
  'access_denied',
  'not_found',
  'identity_mismatch',
  'invalid_response',
  'unsupported',
  'cancelled',
  'unknown',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ProviderError {
  code: ErrorCode;
  /** 已脱敏、可直接展示的说明，不得包含密钥或全文。 */
  message: string;
  /** 同一任务内是否值得重试。 */
  retryable: boolean;
  /** 是否导致当前批次跳过该来源（限流、拒绝访问）。 */
  skipProviderForJob: boolean;
  httpStatus: number | null;
  provider: string | null;
}

const RETRYABLE_CODES: readonly ErrorCode[] = ['network_timeout', 'server_error'];
const SKIP_PROVIDER_CODES: readonly ErrorCode[] = ['rate_limited', 'access_denied'];

export function isRetryableCode(code: ErrorCode): boolean {
  return RETRYABLE_CODES.includes(code);
}

export function skipsProviderForJob(code: ErrorCode): boolean {
  return SKIP_PROVIDER_CODES.includes(code);
}

export interface FailureInput {
  status?: number | null;
  message?: string | null;
  cancelled?: boolean;
  identityMismatch?: boolean;
  provider?: string | null;
}

const TIMEOUT_PATTERN = /timeout|timed out|NS_ERROR_NET_TIMEOUT|连接至服务器时发生错误/i;

/** HTTP 状态与消息文本 → 错误码。先判取消与身份，再判状态码，最后看文本。 */
export function classifyErrorCode(input: FailureInput): ErrorCode {
  if (input.cancelled) return 'cancelled';
  if (input.identityMismatch) return 'identity_mismatch';
  const status = input.status ?? null;
  if (status !== null) {
    if (status === 429) return 'rate_limited';
    if (status === 401 || status === 403) return 'access_denied';
    if (status === 404 || status === 410) return 'not_found';
    if (status === 408 || status === 504) return 'network_timeout';
    if (status >= 500) return 'server_error';
  }
  if (TIMEOUT_PATTERN.test(String(input.message ?? ''))) return 'network_timeout';
  return 'unknown';
}

/** 生成已脱敏的 ProviderError。message 截断到 300 字符，密钥样式一律替换为 [REDACTED]。 */
export function createProviderError(input: FailureInput & { message: string }): ProviderError {
  const code = classifyErrorCode(input);
  return {
    code,
    message: redactSecrets(input.message).slice(0, 300),
    retryable: isRetryableCode(code),
    skipProviderForJob: skipsProviderForJob(code),
    httpStatus: input.status ?? null,
    provider: input.provider ?? null,
  };
}

/** 保留字段名，只替换凭据本体，方便定位是哪个配置项泄露。 */
const KEY_VALUE_PATTERNS: readonly RegExp[] = [
  /((?:api[_-]?key|access[_-]?token|token|secret|password|credential)["'\s:=]+)[\w.\-]{8,}/gi,
  /(bearer\s+)[\w.\-]{8,}/gi,
];

/** 无字段名的裸密钥样式（例如 sk-xxxx）。 */
const BARE_SECRET_PATTERNS: readonly RegExp[] = [/\bsk-[A-Za-z0-9\-_]{8,}/g];

/** 日志与错误消息共用同一脱敏规则；测试会直接校验本函数。 */
export function redactSecrets(text: string): string {
  let result = text;
  for (const pattern of KEY_VALUE_PATTERNS) result = result.replace(pattern, '$1[REDACTED]');
  for (const pattern of BARE_SECRET_PATTERNS) result = result.replace(pattern, '[REDACTED]');
  return result;
}

/** 未分类错误统一转成契约错误，避免各模块自造文案。 */
export function toProviderError(error: unknown, provider: string | null = null): ProviderError {
  const candidate = error as { status?: number; xmlhttp?: { status?: number }; message?: string } | null;
  const status = candidate?.status ?? candidate?.xmlhttp?.status ?? null;
  const message = candidate?.message ?? (typeof error === 'string' ? error : '未知错误');
  return createProviderError({ status, message, provider });
}
