import type { AiProviderConfig, AiUsage } from '../../contracts/ai.js';
import { createProviderError, type ProviderError } from '../../contracts/errors.js';
import { isSuccessStatus, type HttpClient, type HttpResponse } from '../../contracts/http.js';
import type { JobLogger } from '../../contracts/logging.js';
import { isAborted } from '../../core/cancellation.js';
import { backoffDelay } from '../../core/retry.js';
import { AI_MAX_RESPONSE_BYTES, chatCompletionsUrl, sanitizeSchemaName } from './config.js';
import { aiError } from './errors.js';
import type { ChatMessage } from './prompt.js';
import { extractUsage } from './usage.js';

/** 结构化输出模式：首版优先 json_schema，不支持时降级到 json_object + 严格解析。 */
/**
 * 结构化输出模式：
 * - `json_schema`：最严格，部分网关不支持；
 * - `json_object`：仅要求 JSON；
 * - `none`：完全不带 `response_format`，用于连通性探测（400 兜底）。
 */
export type StructuredMode = 'json_schema' | 'json_object' | 'none';

export interface ChatTransport {
  sessionId?: string;
  http: HttpClient;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  nowMs: () => number;
  retryBackoffMs: number;
  retryAfterFallbackMs: number;
}

export interface ChatCallInput {
  connectionProbe?: boolean;
  config: AiProviderConfig;
  apiKey: string;
  messages: readonly ChatMessage[];
  schemaName: string;
  schema: unknown;
  mode: StructuredMode;
  maxOutputTokens: number | null;
  signal: AbortSignal | undefined;
  logger: JobLogger;
  transport: ChatTransport;
}

export interface ChatAttempt {
  attempt: number;
  mode: StructuredMode;
  status: number | null;
  error: ProviderError | null;
  durationMs: number | null;
}

export type ChatCallOutcome =
  | {
    kind: 'ok';
    content: string;
    model: string;
    usage: AiUsage;
    finishReason: string | null;
    attempts: ChatAttempt[];
  }
  | { kind: 'cancelled'; attempts: ChatAttempt[] }
  | { kind: 'failed'; error: ProviderError; attempts: ChatAttempt[] }
  | { kind: 'degrade'; error: ProviderError; attempts: ChatAttempt[]; nextMode: StructuredMode };

const STRUCTURE_HINT = /(response_format|json_schema|json schema|json_object|structured\s*output|json mode)/i;
const UNSUPPORTED_HINT = /(unsupported|not\s+supported|does\s+not\s+support|not\s+support|invalid|unknown|unrecognized|不支持)/i;
const MAX_ERROR_BODY = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbortLike(error: unknown, signal: AbortSignal | undefined): boolean {
  if (isAborted(signal)) return true;
  const candidate = error as { name?: unknown; code?: unknown } | null;
  return candidate?.name === 'AbortError' || candidate?.code === 'ABORT_ERR' || candidate?.name === 'TaskCancelledError';
}

function toTransportError(error: unknown, provider: string): ProviderError {
  const candidate = error as { status?: unknown; xmlhttp?: { status?: unknown }; message?: unknown } | null;
  const rawStatus = candidate?.status ?? candidate?.xmlhttp?.status;
  const status = typeof rawStatus === 'number' ? rawStatus : null;
  const message = typeof candidate?.message === 'string' ? candidate.message : 'AI 请求失败（网络错误）';
  return createProviderError({ status, message, provider });
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 解析 Retry-After：秒数或 HTTP 日期；缺失时用调用方给的兜底延迟。 */
export function parseRetryAfter(headers: Record<string, string> | undefined, fallbackMs: number): number {
  if (!headers) return fallbackMs;
  let raw: string | null = null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'retry-after') raw = value;
  }
  if (raw === null) return fallbackMs;
  const seconds = Number(raw.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60_000);
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) return Math.min(Math.max(0, dateMs - Date.now()), 60_000);
  return fallbackMs;
}

/**
 * 严格解析模型正文：只接受纯 JSON。
 * Markdown 代码块、前后缀说明文字都视为 invalid_response，不做猜测性修复。
 */
export function parseStructuredContent(content: string): { ok: true; raw: unknown } | { ok: false; reason: string } {
  const trimmed = content.trim();
  if (!trimmed) return { ok: false, reason: '模型返回了空内容' };
  try {
    return { ok: true, raw: JSON.parse(trimmed) as unknown };
  } catch {
    return { ok: false, reason: '模型返回的内容不是 JSON（严格解析失败）' };
  }
}

interface ParsedChatSuccess {
  ok: true;
  content: string;
  model: string;
  usage: AiUsage;
  finishReason: string | null;
}

interface ParsedChatFailure {
  ok: false;
  error: ProviderError;
}

function parseChatResponse(body: string, fallbackModel: string, provider: string): ParsedChatSuccess | ParsedChatFailure {
  let data: unknown;
  try {
    data = JSON.parse(body) as unknown;
  } catch {
    return { ok: false, error: aiError('invalid_response', '服务返回的响应体不是 JSON', { status: 200, provider }) };
  }
  if (!isRecord(data)) {
    return { ok: false, error: aiError('invalid_response', '服务返回的响应结构无法识别', { status: 200, provider }) };
  }
  if (data.error !== undefined && data.error !== null) {
    const errorRecord = isRecord(data.error) ? data.error : null;
    const message = typeof errorRecord?.message === 'string' ? errorRecord.message : '服务在响应体里返回了错误';
    return { ok: false, error: aiError('invalid_response', `服务返回错误：${message}`, { status: 200, provider }) };
  }
  const choices = data.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return { ok: false, error: aiError('invalid_response', '服务响应缺少 choices', { status: 200, provider }) };
  }
  const first = choices[0] as unknown;
  const message = isRecord(first) ? first.message : null;
  const content = isRecord(message) ? message.content : null;
  if (typeof content !== 'string' || !content.trim()) {
    return { ok: false, error: aiError('invalid_response', '服务响应缺少 message.content', { status: 200, provider }) };
  }
  const finishReason = isRecord(first) && typeof first.finish_reason === 'string' ? first.finish_reason : null;
  const model = typeof data.model === 'string' && data.model.trim() ? data.model : fallbackModel;
  return { ok: true, content, model, usage: extractUsage(data.usage), finishReason };
}

function buildRequestBody(input: ChatCallInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: input.config.model,
    messages: input.messages.map((message) => ({ role: message.role, content: message.content })),
  };
  // 短结构化任务与连接探测使用相同的非思考模式，避免输出预算全被推理耗尽。
  if (/deepseek.*(?:v4|flash)|^deepseek-flash$/i.test(input.config.model)) body.thinking = { type: 'disabled' };
  if (input.connectionProbe) {
    body.max_tokens = input.maxOutputTokens ?? 128;
  }
  if (input.mode === 'none') {
    // 最小请求不带 response_format/temperature；连接探测仍限制输出，
    // DeepSeek 探测显式关闭思考，避免小输出上限被思考内容耗尽。
    return body;
  }
  body.temperature = 0;
  if (input.maxOutputTokens !== null) body.max_tokens = input.maxOutputTokens;
  if (input.mode === 'json_schema') {
    body.response_format = {
      type: 'json_schema',
      json_schema: {
        name: sanitizeSchemaName(input.schemaName),
        strict: true,
        schema: input.schema,
      },
    };
  } else {
    body.response_format = { type: 'json_object' };
  }
  return body;
}

/** Go 要求真实客户端标识和稳定会话 id；只对官方 Go 地址发送。 */
export function providerRoutingHeaders(baseUrl: string, sessionId: string): Record<string, string> {
  return /^https:\/\/opencode\.ai\/(?:zen\/go|inference\/go)(?:\/|$)/i.test(baseUrl)
    ? { 'x-opencode-session': sessionId, 'user-agent': 'zotero-paper-enricher/0.3.49' }
    : {};
}

function indicatesUnsupportedStructuredOutput(text: string): boolean {
  return STRUCTURE_HINT.test(text) && UNSUPPORTED_HINT.test(text);
}

async function waitOrCancelled(
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
  delayMs: number,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  try {
    await sleep(delayMs, signal);
    return true;
  } catch (error) {
    return !isAbortLike(error, signal);
  }
}

/**
 * 调用 OpenAI 兼容的 chat/completions。
 *
 * 重试策略（总尝试次数 2）：
 * - 超时与 5xx：退避后重试一次；
 * - 429：按 Retry-After（缺失时用兜底延迟）等待后重试一次；
 * - 401/403：不重试，提示检查密钥；
 * - 400/422 且明确不支持 response_format/json_schema：返回 degrade 让调用方换 json_object。
 */
export async function callChatCompletion(input: ChatCallInput): Promise<ChatCallOutcome> {
  const provider = input.config.providerId;
  const endpoint = chatCompletionsUrl(input.config.baseUrl);
  const attempts: ChatAttempt[] = [];
  const body = JSON.stringify(buildRequestBody(input));
  const headers: Record<string, string> = {
    ...providerRoutingHeaders(input.config.baseUrl, input.transport.sessionId ??= `pe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`),
    'content-type': 'application/json',
    accept: 'application/json',
    authorization: `Bearer ${input.apiKey}`,
  };

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (isAborted(input.signal)) return { kind: 'cancelled', attempts };
    const startedAt = input.transport.nowMs();
    let response: HttpResponse;
    try {
      response = await input.transport.http.request(endpoint, {
        method: 'POST',
        headers,
        body,
        timeoutMs: input.config.timeoutMs,
        signal: input.signal,
        maxBytes: AI_MAX_RESPONSE_BYTES,
      });
    } catch (error) {
      const durationMs = input.transport.nowMs() - startedAt;
      if (isAbortLike(error, input.signal)) {
        attempts.push({
          attempt,
          mode: input.mode,
          status: null,
          error: aiError('cancelled', 'AI 请求已取消', { provider }),
          durationMs,
        });
        return { kind: 'cancelled', attempts };
      }
      const failure = toTransportError(error, provider);
      attempts.push({ attempt, mode: input.mode, status: failure.httpStatus, error: failure, durationMs });
      if (!failure.retryable || attempt === 2) return { kind: 'failed', error: failure, attempts };
      const delay = backoffDelay(attempt, input.transport.retryBackoffMs, 30_000);
      input.logger.debug('ai 网络错误，退避后重试', { attempt, delayMs: delay, code: failure.code });
      if (!(await waitOrCancelled(input.transport.sleep, delay, input.signal))) return { kind: 'cancelled', attempts };
      continue;
    }

    const durationMs = input.transport.nowMs() - startedAt;

    if (isSuccessStatus(response.status)) {
      const parsed = parseChatResponse(response.body, input.config.model, provider);
      if (!parsed.ok) {
        attempts.push({ attempt, mode: input.mode, status: response.status, error: parsed.error, durationMs });
        return { kind: 'failed', error: parsed.error, attempts };
      }
      attempts.push({ attempt, mode: input.mode, status: response.status, error: null, durationMs });
      return {
        kind: 'ok',
        content: parsed.content,
        model: parsed.model,
        usage: parsed.usage,
        finishReason: parsed.finishReason,
        attempts,
      };
    }

    const status = response.status;
    const bodyText = truncate(response.body ?? '', MAX_ERROR_BODY);

    if (status === 429) {
      const failure = aiError('rate_limited', `AI 服务限流（HTTP 429）：${bodyText}`, { status, provider });
      attempts.push({ attempt, mode: input.mode, status, error: failure, durationMs });
      if (attempt === 2) return { kind: 'failed', error: failure, attempts };
      const delay = parseRetryAfter(response.headers, input.transport.retryAfterFallbackMs);
      input.logger.warn('ai 限流，按 Retry-After 退避一次', { delayMs: delay });
      if (!(await waitOrCancelled(input.transport.sleep, delay, input.signal))) return { kind: 'cancelled', attempts };
      continue;
    }

    if (status === 401 || status === 403) {
      const failure = aiError(
        'access_denied',
        `AI 服务拒绝访问（HTTP ${status}）：请检查 API 密钥配置（credentialRef 指向的凭据）。${bodyText}`,
        { status, provider },
      );
      attempts.push({ attempt, mode: input.mode, status, error: failure, durationMs });
      return { kind: 'failed', error: failure, attempts };
    }

    // 400/422 且是 json_schema：先降级到 json_object（不依赖服务端错误文案，
    // 不同网关对"不支持结构化输出"的措辞差异很大，按文案判断经常漏判）。
    if ((status === 400 || status === 422) && input.mode === 'json_schema') {
      const failure = aiError(
        'unsupported',
        `服务不接受 json_schema 结构化输出（HTTP ${status}），将降级为 json_object 严格解析：${bodyText}`,
        { status, provider },
      );
      attempts.push({ attempt, mode: input.mode, status, error: failure, durationMs });
      if (indicatesUnsupportedStructuredOutput(bodyText)) {
        input.logger.warn('ai 明确不支持 json_schema，降级为 json_object', { status });
      }
      return { kind: 'degrade', error: failure, attempts, nextMode: 'json_object' };
    }

    if (status === 408 || status === 504 || status >= 500) {
      const timeout = status === 408 || status === 504;
      const failure = timeout
        ? aiError('network_timeout', `AI 服务响应超时（HTTP ${status}）`, { status, provider })
        : aiError('server_error', `AI 服务暂时不可用（HTTP ${status}）`, { status, provider });
      attempts.push({ attempt, mode: input.mode, status, error: failure, durationMs });
      if (attempt === 2) return { kind: 'failed', error: failure, attempts };
      const delay = backoffDelay(attempt, input.transport.retryBackoffMs, 30_000);
      input.logger.warn('ai 服务端错误，退避后重试', { attempt, delayMs: delay, status });
      if (!(await waitOrCancelled(input.transport.sleep, delay, input.signal))) return { kind: 'cancelled', attempts };
      continue;
    }

    const classified = createProviderError({
      status,
      message: `AI 请求被拒绝（HTTP ${status}）：${bodyText}`,
      provider,
    });
    // 4xx 是"服务不接受这次请求"，不是"响应无法解析"——用 unsupported 更准确，
    // 具体原因在 message 里（已带服务端返回的说明）。
    const failure =
      classified.code === 'unknown' ? aiError('unsupported', classified.message, { status, provider }) : classified;
    attempts.push({ attempt, mode: input.mode, status, error: failure, durationMs });
    return { kind: 'failed', error: failure, attempts };
  }

  return { kind: 'failed', error: aiError('unknown', 'AI 请求未能完成', { provider }), attempts };
}
