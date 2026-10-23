import { DEFAULT_AI_CONFIG, type AiCredentialRef, type AiProviderConfig } from '../../contracts/ai.js';
import { validateHttpUrl } from '../../contracts/http.js';
import type { AiPricing } from './types.js';

/**
 * 首版提示词版本。改动系统固定说明或材料边界时递增，缓存键随之失效。
 */
export const AI_PROMPT_VERSION = 'ai.structured.v1';

/** 未配置上下文上限时的字符兜底：超出直接拒绝，不截断（D1）。 */
export const AI_DEFAULT_MAX_INPUT_CHARACTERS = 60_000;
/** 请求未给 maxOutputTokens 时，为输出预留的 token 数。 */
export const AI_DEFAULT_RESERVED_OUTPUT_TOKENS = 1_024;
/** 系统说明、分隔符与角色消息的粗略开销。 */
export const AI_PROMPT_OVERHEAD_TOKENS = 200;
export const AI_DEFAULT_CACHE_CAPACITY = 50;
/** 预览确认有效期：批量运行可能持续很久，太短会让后段条目全部被拒绝。 */
export const AI_DEFAULT_PREVIEW_TTL_MS = 60 * 60_000;
export const AI_DEFAULT_RETRY_BACKOFF_MS = 500;
export const AI_DEFAULT_RETRY_AFTER_MS = 1_000;
export const AI_MAX_PREVIEW_TICKETS = 1_000;
export const AI_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]'];
const VERSION_SUFFIX = /\/v\d+[a-z0-9.]*$/i;
const CHAT_SUFFIX = /\/chat\/completions$/i;

export interface AiConfigIssue {
  field: string;
  reason: string;
}

export interface AiConfigResult {
  config: AiProviderConfig | null;
  issues: AiConfigIssue[];
  notes: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

/** 本机服务允许 http，其余必须 https。 */
export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return LOCAL_HOSTS.includes(parsed.hostname);
  } catch {
    return false;
  }
}

/** 拼接 chat/completions 端点；已带版本号或完整路径时按原样补全。 */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (!base) return '';
  if (CHAT_SUFFIX.test(base)) return base;
  if (VERSION_SUFFIX.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

function parseCredential(raw: unknown, issues: AiConfigIssue[]): AiCredentialRef | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    issues.push({ field: 'credential', reason: '只接受 credentialId 引用，禁止把密钥直接写进配置' });
    return null;
  }
  if (!isRecord(raw)) {
    issues.push({ field: 'credential', reason: '凭据必须是 { credentialId } 对象' });
    return null;
  }
  const credentialId = trimmedString(raw.credentialId);
  if (!credentialId) {
    issues.push({ field: 'credential.credentialId', reason: '凭据引用不能为空' });
    return null;
  }
  return { credentialId };
}

/**
 * 校验并归一化外部传入的 AI 配置。
 *
 * 只接受凭据引用；密钥本体永远不进入配置对象。
 */
export function normalizeAiConfig(raw: unknown): AiConfigResult {
  const issues: AiConfigIssue[] = [];
  const notes: string[] = [];
  if (!isRecord(raw)) {
    return { config: null, issues: [{ field: 'config', reason: '配置必须是对象' }], notes };
  }

  const baseUrl = trimmedString(raw.baseUrl);
  if (!baseUrl) {
    issues.push({ field: 'baseUrl', reason: '接口地址不能为空' });
  } else {
    for (const issue of validateHttpUrl(baseUrl)) issues.push({ field: 'baseUrl', reason: issue });
    if (!issues.some((item) => item.field === 'baseUrl') && !baseUrl.startsWith('https://') && !isLocalBaseUrl(baseUrl)) {
      issues.push({ field: 'baseUrl', reason: '远程 AI 接口必须使用 https；本机服务才可用 http' });
    }
  }

  const model = trimmedString(raw.model);
  if (!model) issues.push({ field: 'model', reason: '模型名称不能为空' });

  const providerId = trimmedString(raw.providerId) || 'openai-compatible';

  const timeoutMs = positiveNumber(raw.timeoutMs, DEFAULT_AI_CONFIG.timeoutMs);
  if (raw.timeoutMs !== undefined && timeoutMs === DEFAULT_AI_CONFIG.timeoutMs && raw.timeoutMs !== DEFAULT_AI_CONFIG.timeoutMs) {
    notes.push(`timeoutMs 无效，已使用默认值 ${DEFAULT_AI_CONFIG.timeoutMs}`);
  }

  let contextLimitTokens: number | null = null;
  if (raw.contextLimitTokens !== undefined && raw.contextLimitTokens !== null) {
    const value = positiveNumber(raw.contextLimitTokens, 0);
    if (value > 0) contextLimitTokens = value;
    else issues.push({ field: 'contextLimitTokens', reason: '上下文上限必须是正整数或 null' });
  }

  if (raw.maxConcurrency !== undefined && raw.maxConcurrency !== 1) {
    notes.push('首版串行执行，maxConcurrency 固定为 1');
  }

  const credential = parseCredential(raw.credential, issues);

  if (issues.length) return { config: null, issues, notes };

  return {
    config: {
      providerId,
      baseUrl,
      model,
      timeoutMs,
      maxConcurrency: 1,
      contextLimitTokens,
      credential,
    },
    issues,
    notes,
  };
}

export interface PricingResult {
  pricing: AiPricing | null;
  issues: AiConfigIssue[];
}

/** 单价必须是非负有限数且带币种，否则不估算费用。 */
export function normalizePricing(raw: unknown): PricingResult {
  if (raw === undefined || raw === null) return { pricing: null, issues: [] };
  if (!isRecord(raw)) {
    return { pricing: null, issues: [{ field: 'pricing', reason: '单价必须是对象' }] };
  }
  const input = raw.inputPer1kTokens;
  const output = raw.outputPer1kTokens;
  const currency = trimmedString(raw.currency);
  const issues: AiConfigIssue[] = [];
  if (typeof input !== 'number' || !Number.isFinite(input) || input < 0) {
    issues.push({ field: 'pricing.inputPer1kTokens', reason: '输入单价必须是非负数' });
  }
  if (typeof output !== 'number' || !Number.isFinite(output) || output < 0) {
    issues.push({ field: 'pricing.outputPer1kTokens', reason: '输出单价必须是非负数' });
  }
  if (!currency) issues.push({ field: 'pricing.currency', reason: '币种不能为空' });
  if (issues.length) return { pricing: null, issues };
  return {
    pricing: { inputPer1kTokens: input as number, outputPer1kTokens: output as number, currency },
    issues,
  };
}

/** 名字只用于 response_format.json_schema.name，必须符合常见服务端的字符集限制。 */
export function sanitizeSchemaName(name: string): string {
  const cleaned = name.trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  return cleaned || 'structured_output';
}
