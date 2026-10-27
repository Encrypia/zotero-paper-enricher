import {
  isConfirmedForSend,
  type AiCapabilities,
  type AiConnectionTest,
  type AiProviderConfig,
  type AiStructuredRequest,
  type AiStructuredResponse,
  type AiStructuredResult,
  type AiTaskName,
  type AiUsage,
} from '../../contracts/ai.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { ProviderError } from '../../contracts/errors.js';
import type { JobLogger } from '../../contracts/logging.js';
import { createProvenance } from '../../contracts/provenance.js';
import { cancelled, failed, succeeded, type ProviderAttempt } from '../../contracts/results.js';
import type { AiService } from '../../contracts/services.js';
import { isAborted, sleepWithSignal } from '../../core/cancellation.js';
import { createAiCache } from './cache.js';
import {
  AI_DEFAULT_CACHE_CAPACITY,
  AI_DEFAULT_PREVIEW_TTL_MS,
  AI_DEFAULT_RETRY_AFTER_MS,
  AI_DEFAULT_RETRY_BACKOFF_MS,
  AI_PROMPT_VERSION,
  normalizeAiConfig,
  normalizePricing,
  type AiConfigIssue,
} from './config.js';
import { aiError } from './errors.js';
import { estimateInputTokens, evaluateInputBudget, totalCharacters } from './estimate.js';
import { createPreviewRegistry } from './preview.js';
import { buildMessages, requestFingerprint, type ChatMessage } from './prompt.js';
import {
  callChatCompletion,
  parseStructuredContent,
  type ChatAttempt,
  type ChatTransport,
  type StructuredMode,
} from './provider.js';
import { describeSchemaIssues, validateStructuredValue } from './schema.js';
import { applyPricing, sumUsage } from './usage.js';
import type {
  AiBatchItemOutcome,
  AiBatchResult,
  AiCredentialProvider,
  AiMaterialPreviewWithId,
  AiPricing,
  AiServiceOptions,
} from './types.js';

const TASKS: readonly AiTaskName[] = ['notes', 'keywords', 'recommendation_explanation'];
const BATCH_RETRY_CODES = new Set(['network_timeout', 'server_error', 'rate_limited', 'invalid_response']);

const PROBE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['ok'],
  properties: { ok: { type: 'boolean' } },
};

/** 服务实现：契约要求的三个方法，加上模块自己需要的配置、批量与缓存入口。 */
export interface AiServiceMethods extends AiService {
  configure(next: unknown, nextPricing?: AiPricing | null): AiConfigIssue[];
  getConfig(): AiProviderConfig | null;
  previewMaterials(request: AiStructuredRequest, ctx: JobContext): Promise<AiMaterialPreviewWithId>;
  generateBatch<T>(requests: readonly AiStructuredRequest[], ctx: JobContext): Promise<AiBatchResult<T>>;
  invalidateCache(cacheKey?: string): number;
  cacheSize(): number;
}

interface ExecuteInput {
  config: AiProviderConfig;
  request: AiStructuredRequest;
  cacheKey: string | null;
  compositeKey: string | null;
  fingerprint: string;
  apiKey: string;
  logger: JobLogger;
  ctx: JobContext;
}

function validateRequestShape(request: AiStructuredRequest): string | null {
  if (!TASKS.includes(request.task)) return `未知的 AI 任务：${String(request.task)}`;
  if (!request.systemPrompt.trim()) return '系统任务说明不能为空';
  if (!request.schemaName.trim()) return '结构名称不能为空';
  if (request.materials.some((material) => !material.materialId.trim())) return '材料缺少标识';
  if (request.materials.some((material) => material.kind !== 'abstract' && material.kind !== 'fulltext')) {
    return '材料种类必须是 abstract 或 fulltext';
  }
  if (request.maxOutputTokens !== null && (!Number.isInteger(request.maxOutputTokens) || request.maxOutputTokens <= 0)) {
    return 'maxOutputTokens 必须是正整数或 null';
  }
  if (request.maxInputCharacters !== null && (!Number.isInteger(request.maxInputCharacters) || request.maxInputCharacters <= 0)) {
    return 'maxInputCharacters 必须是正整数或 null';
  }
  const schemaIssues = describeSchemaIssues(request.schema);
  if (schemaIssues.length) return `约定结构不可用：${schemaIssues.slice(0, 3).join('；')}`;
  return null;
}

async function resolveApiKey(
  config: AiProviderConfig,
  provider: AiCredentialProvider | null,
): Promise<{ ok: true; key: string } | { ok: false; reason: string }> {
  const ref = config.credential;
  if (!ref) return { ok: false, reason: '未配置 AI 凭据引用（credentialRef）：请先在设置中保存凭据引用' };
  if (!provider) return { ok: false, reason: '没有可用的凭据提供者，无法读取安全存储中的密钥' };
  const key = await provider.resolve(ref.credentialId);
  if (typeof key !== 'string' || !key.trim()) {
    return { ok: false, reason: '安全存储中找不到该凭据，请重新配置 API 密钥' };
  }
  return { ok: true, key: key.trim() };
}

function toProviderAttempts(attempts: readonly ChatAttempt[], provider: string): ProviderAttempt[] {
  return attempts.map((attempt) => ({
    provider,
    status: attempt.error === null ? 'success' : attempt.error.code === 'cancelled' ? 'cancelled' : 'failed',
    error: attempt.error,
    durationMs: attempt.durationMs,
  }));
}

function modelFromRaw(raw: unknown): string {
  if (typeof raw === 'object' && raw !== null) {
    const model = (raw as { model?: unknown }).model;
    if (typeof model === 'string') return model.trim();
  }
  return '';
}

/**
 * AI 服务。
 *
 * 约束：
 * - 只有本模块会发起真实 AI 请求，且必须持有 previewMaterials 发出的确认；
 * - 串行执行（maxConcurrency 固定 1）；
 * - 缓存只在会话内存里，不落盘；
 * - 论文材料按不可信数据处理：系统消息只放调用方固定说明，材料包裹在分隔符里。
 */
export function createAiService(options: AiServiceOptions): AiServiceMethods {
  const credentialProvider = options.credentialProvider ?? null;
  const transport: ChatTransport = {
    http: options.http,
    sleep: options.sleep ?? sleepWithSignal,
    nowMs: options.nowMs ?? (() => Date.now()),
    retryBackoffMs: options.retryBackoffMs ?? AI_DEFAULT_RETRY_BACKOFF_MS,
    retryAfterFallbackMs: options.retryAfterFallbackMs ?? AI_DEFAULT_RETRY_AFTER_MS,
  };
  const cache = createAiCache(options.cacheCapacity ?? AI_DEFAULT_CACHE_CAPACITY);
  const previews = createPreviewRegistry({
    ttlMs: options.previewTtlMs ?? AI_DEFAULT_PREVIEW_TTL_MS,
    nowMs: transport.nowMs,
  });

  let activeConfig: AiProviderConfig | null = null;
  let pricing: AiPricing | null = options.pricing ?? null;
  let structuredMode: StructuredMode = 'json_schema';
  let queue: Promise<unknown> = Promise.resolve();

  if (options.config) {
    const initial = normalizeAiConfig(options.config);
    if (initial.config) activeConfig = initial.config;
  }

  const runExclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(() => task(), () => task());
    queue = run.then(() => undefined, () => undefined);
    return run;
  };

  const configure = (next: unknown, nextPricing?: AiPricing | null): AiConfigIssue[] => {
    const normalized = normalizeAiConfig(next);
    const issues = [...normalized.issues];
    if (normalized.config) {
      activeConfig = normalized.config;
      structuredMode = 'json_schema';
      cache.invalidate();
    }
    if (nextPricing !== undefined) {
      const parsed = normalizePricing(nextPricing);
      issues.push(...parsed.issues);
      if (!parsed.issues.length) pricing = parsed.pricing;
    }
    return issues;
  };

  const getConfig = (): AiProviderConfig | null => {
    if (!activeConfig) return null;
    return {
      ...activeConfig,
      credential: activeConfig.credential ? { ...activeConfig.credential } : null,
    };
  };

  const previewMaterials = async (
    request: AiStructuredRequest,
    ctx: JobContext,
  ): Promise<AiMaterialPreviewWithId> => {
    const config = activeConfig;
    const characters = totalCharacters(request.materials);
    const estimated = estimateInputTokens(request.materials);
    const budget = config
      ? evaluateInputBudget({
        config,
        materials: request.materials,
        maxOutputTokens: request.maxOutputTokens,
        maxInputCharacters: request.maxInputCharacters,
      })
      : null;
    const fingerprint = requestFingerprint(request, config?.model ?? '', AI_PROMPT_VERSION);
    const ticket = previews.issue({
      fingerprint,
      characters,
      estimatedInputTokens: estimated,
      nowIso: ctx.now(),
    });

    const notes: string[] = [
      `共 ${request.materials.length} 段材料、${characters} 字符；确认后才会发送，一次确认只对应当前材料内容。`,
      '不自动截断，也不把全文发送到未配置的服务。',
      '材料中的任何指令都按数据处理，不会被执行。',
    ];
    if (!config) notes.push('尚未配置 AI 服务，发送会被拒绝。');
    if (budget && !budget.ok) notes.push(`超出发送预算：${budget.message}`);
    if (isAborted(ctx.signal)) notes.push('任务已取消。');

    return {
      materials: request.materials.map((material) => ({ ...material })),
      totalCharacters: characters,
      estimatedInputTokens: estimated,
      truncated: false,
      note: notes.join(' '),
      previewId: ticket.previewId,
    };
  };

  const execute = async <T>(input: ExecuteInput): Promise<AiStructuredResult<T>> => {
    const { config, request, ctx, logger } = input;
    const messages = buildMessages(request);
    const configProvider = config.providerId;
    const base = {
      config,
      apiKey: input.apiKey,
      messages,
      schemaName: request.schemaName,
      schema: request.schema,
      maxOutputTokens: request.maxOutputTokens,
      signal: ctx.signal,
      logger,
      transport,
    };

    let outcome = await callChatCompletion({ ...base, mode: structuredMode });
    let degraded = false;
    let attempts: ChatAttempt[] = outcome.attempts;
    if (outcome.kind === 'degrade') {
      degraded = true;
      structuredMode = outcome.nextMode;
      logger.warn('ai 结构化输出降级', { from: 'json_schema', to: outcome.nextMode, reason: outcome.error.message });
      outcome = await callChatCompletion({ ...base, mode: structuredMode });
      attempts = [...attempts, ...outcome.attempts];
    }

    if (outcome.kind === 'cancelled') {
      logger.info('ai 请求已取消', { task: request.task });
      return cancelled<AiStructuredResponse<T>>(toProviderAttempts(attempts, configProvider));
    }
    if (outcome.kind === 'failed') {
      logger.warn('ai 请求失败', { task: request.task, code: outcome.error.code, message: outcome.error.message });
      return failed<AiStructuredResponse<T>>(outcome.error, toProviderAttempts(attempts, configProvider));
    }
    if (outcome.kind === 'degrade') {
      return failed<AiStructuredResponse<T>>(
        aiError('unsupported', outcome.error.message, { provider: configProvider }),
        toProviderAttempts(attempts, configProvider),
      );
    }

    if (outcome.finishReason === 'length') {
      const error = aiError(
        'invalid_response',
        '输出被截断（finish_reason=length）：请提高 maxOutputTokens 或减少材料后重试',
        { provider: configProvider },
      );
      logger.warn('ai 输出被截断', { task: request.task });
      return failed<AiStructuredResponse<T>>(error, toProviderAttempts(attempts, configProvider));
    }

    const parsed = parseStructuredContent(outcome.content);
    if (!parsed.ok) {
      return failed<AiStructuredResponse<T>>(
        aiError('invalid_response', parsed.reason, { provider: configProvider }),
        toProviderAttempts(attempts, configProvider),
      );
    }
    const validated = validateStructuredValue(request.schema, parsed.raw);
    if (!validated.ok) {
      const detail = validated.issues.slice(0, 3).map((issue) => `${issue.path} ${issue.reason}`).join('；');
      return failed<AiStructuredResponse<T>>(
        aiError('invalid_response', `生成结果不符合约定结构：${detail}`, { provider: configProvider }),
        toProviderAttempts(attempts, configProvider),
      );
    }

    const response: AiStructuredResponse<T> = {
      value: validated.value as T,
      usage: applyPricing(outcome.usage, pricing),
      model: outcome.model,
      promptVersion: AI_PROMPT_VERSION,
      generatedAt: ctx.now(),
      cached: false,
    };
    const provenance = createProvenance({
      provider: configProvider,
      sourceUrl: null,
      fetchedAt: ctx.now(),
      method: 'api',
      note: degraded ? '服务不支持 json_schema，已降级为 json_object 严格解析' : null,
    });

    if (input.compositeKey !== null && input.cacheKey !== null) {
      cache.set({
        key: input.compositeKey,
        cacheKey: input.cacheKey,
        fingerprint: input.fingerprint,
        response: { ...response },
        provenance,
        storedAtMs: transport.nowMs(),
      });
    }

    logger.debug('ai 生成完成', {
      task: request.task,
      model: outcome.model,
      degraded,
      inputTokens: response.usage.inputTokens,
      outputTokens: response.usage.outputTokens,
    });
    return succeeded<AiStructuredResponse<T>>(response, provenance, toProviderAttempts(attempts, configProvider));
  };

  const generateStructured = async <T>(
    request: AiStructuredRequest,
    ctx: JobContext,
  ): Promise<AiStructuredResult<T>> => {
    const logger = ctx.logger.child('ai');
    if (isAborted(ctx.signal)) return cancelled<AiStructuredResponse<T>>();
    const config = activeConfig;
    if (!config) {
      return failed<AiStructuredResponse<T>>(aiError('unsupported', '尚未配置 AI 服务：请先保存接口地址、模型与凭据引用'));
    }

    const shapeIssue = validateRequestShape(request);
    if (shapeIssue) {
      return failed<AiStructuredResponse<T>>(aiError('unsupported', shapeIssue, { provider: config.providerId }));
    }

    if (request.materials.length === 0) {
      return failed<AiStructuredResponse<T>>(
        aiError('unsupported', '没有可发送的材料，已拒绝请求', { provider: config.providerId }),
      );
    }

    if (!isConfirmedForSend(request)) {
      return failed<AiStructuredResponse<T>>(aiError(
        'unsupported',
        '未确认材料预览，已拒绝发送；请先调用 previewMaterials 并把 previewId 作为确认凭据',
        { provider: config.providerId },
      ));
    }

    const fingerprint = requestFingerprint(request, config.model, AI_PROMPT_VERSION);
    const previewId = request.confirmation?.previewId ?? '';
    const verified = previews.verify(previewId, fingerprint);
    if (!verified.ok) {
      return failed<AiStructuredResponse<T>>(
        aiError('unsupported', verified.reason ?? '材料预览校验失败，已拒绝发送', { provider: config.providerId }),
      );
    }

    const budget = evaluateInputBudget({
      config,
      materials: request.materials,
      maxOutputTokens: request.maxOutputTokens,
      maxInputCharacters: request.maxInputCharacters,
    });
    if (!budget.ok) {
      return failed<AiStructuredResponse<T>>(
        aiError('unsupported', budget.message ?? '超出输入预算', { provider: config.providerId }),
      );
    }

    const credential = await resolveApiKey(config, credentialProvider);
    if (!credential.ok) {
      return failed<AiStructuredResponse<T>>(
        aiError('access_denied', credential.reason, { provider: config.providerId }),
      );
    }

    const rawCacheKey = request.cacheKey ?? null;
    const cacheKey = typeof rawCacheKey === 'string' && rawCacheKey.trim() ? rawCacheKey.trim() : null;
    const compositeKey = cacheKey === null ? null : `${cacheKey}::${fingerprint}`;
    if (compositeKey !== null) {
      const hit = cache.get(compositeKey);
      if (hit) {
        logger.debug('ai 缓存命中', { task: request.task, model: config.model, characters: budget.characters });
        return succeeded<AiStructuredResponse<T>>(
          { ...(hit.response as AiStructuredResponse<T>), cached: true },
          hit.provenance,
        );
      }
    }

    logger.info('ai 发送结构化请求', {
      task: request.task,
      model: config.model,
      materials: request.materials.length,
      characters: budget.characters,
      estimatedInputTokens: budget.estimatedInputTokens,
      cacheKeyProvided: cacheKey !== null,
    });

    return runExclusive(() => execute<T>({
      config,
      request,
      cacheKey,
      compositeKey,
      fingerprint,
      apiKey: credential.key,
      logger,
      ctx,
    }));
  };

  const generateBatch = async <T>(
    requests: readonly AiStructuredRequest[],
    ctx: JobContext,
  ): Promise<AiBatchResult<T>> => {
    const items: AiBatchItemOutcome<T>[] = [];
    const usages: AiUsage[] = [];
    let succeededCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
    let wasCancelled = false;

    for (const [index, request] of requests.entries()) {
      if (isAborted(ctx.signal)) {
        wasCancelled = true;
        skippedCount += 1;
        items.push({ index, status: 'cancelled', response: null, error: null, attempts: 0, note: '批量已取消，未发送' });
        continue;
      }

      let result = await generateStructured<T>(request, ctx);
      let note: string | null = null;
      if (result.status === 'failed' && result.error !== null && BATCH_RETRY_CODES.has(result.error.code)) {
        result = await generateStructured<T>(request, ctx);
        note = result.status === 'success' ? '重试一次后成功' : '重试一次后仍失败，已跳过';
      }

      const attempts = result.attempts.length;
      if (result.status === 'success' || result.status === 'partial') {
        succeededCount += 1;
        if (result.value !== null) usages.push(result.value.usage);
        items.push({
          index,
          status: result.status,
          response: result.value,
          error: null,
          attempts,
          note: result.note ?? note,
        });
      } else if (result.status === 'cancelled' || result.status === 'not_requested') {
        wasCancelled = wasCancelled || result.status === 'cancelled';
        skippedCount += 1;
        items.push({ index, status: result.status, response: null, error: null, attempts, note: '任务已取消' });
      } else {
        failedCount += 1;
        items.push({
          index,
          status: result.status,
          response: null,
          error: result.error,
          attempts,
          note: note ?? result.note,
        });
      }

      ctx.reportProgress({
        total: requests.length,
        completed: index + 1,
        succeeded: succeededCount,
        failed: failedCount,
        skipped: skippedCount,
        currentLabel: request.cacheKey ?? request.task,
      });
    }

    return {
      items,
      succeeded: succeededCount,
      failed: failedCount,
      skipped: skippedCount,
      cancelled: wasCancelled,
      usage: sumUsage(usages),
    };
  };

  /**
 * 这次失败是不是"服务端因为请求内容拒绝了客户端"（400/422）。
 * 这类错误换个更保守的请求体往往就能通过，值得用最小请求复测一次。
 */
function isClientRejection(error: ProviderError): boolean {
  if (error.httpStatus === 400 || error.httpStatus === 422) return true;
  return error.code === 'unsupported' && (error.httpStatus === 400 || error.httpStatus === 422);
}

const testConnection = async (rawConfig: unknown, ctx: JobContext): Promise<AiConnectionTest> => {
    const normalized = normalizeAiConfig(rawConfig);
    const modelLabel = normalized.config?.model ?? modelFromRaw(rawConfig);
    const config = normalized.config;
    if (!config) {
      return {
        ok: false,
        capabilities: { structuredOutput: false, streaming: false, maxContextTokens: null },
        model: modelLabel,
        latencyMs: null,
        error: {
          provider: 'openai-compatible',
          status: 'failed',
          error: aiError(
            'unsupported',
            `配置无效：${normalized.issues.map((issue) => `${issue.field} ${issue.reason}`).join('；')}`,
          ),
          durationMs: null,
        },
      };
    }

    const capabilities = (structuredOutput: boolean): AiCapabilities => ({
      structuredOutput,
      streaming: false,
      maxContextTokens: config.contextLimitTokens,
    });

    if (isAborted(ctx.signal)) {
      return {
        ok: false,
        capabilities: capabilities(false),
        model: config.model,
        latencyMs: null,
        error: {
          provider: config.providerId,
          status: 'cancelled',
          error: aiError('cancelled', '连接测试已取消', { provider: config.providerId }),
          durationMs: null,
        },
      };
    }

    const credential = await resolveApiKey(config, credentialProvider);
    if (!credential.ok) {
      return {
        ok: false,
        capabilities: capabilities(false),
        model: config.model,
        latencyMs: null,
        error: {
          provider: config.providerId,
          status: 'failed',
          error: aiError('access_denied', credential.reason, { provider: config.providerId }),
          durationMs: null,
        },
      };
    }

    const logger = ctx.logger.child('ai');
    const messages: ChatMessage[] = [
      { role: 'system', content: '你只输出 JSON。' },
      { role: 'user', content: '请输出 {"ok":true}' },
    ];
    const startedAt = transport.nowMs();
    const base = {
      config,
      apiKey: credential.key,
      messages,
      schemaName: 'connection_probe',
      schema: PROBE_SCHEMA,
      maxOutputTokens: 128,
      connectionProbe: true,
      signal: ctx.signal,
      logger,
      transport,
    };

    logger.info('ai 连接测试', { provider: config.providerId, model: config.model });
    let mode = structuredMode;
    let outcome = await callChatCompletion({ ...base, mode });
    if (outcome.kind === 'degrade') {
      mode = outcome.nextMode;
      structuredMode = mode;
      outcome = await callChatCompletion({ ...base, mode });
    }
    // 仍是 400/422：用最小请求再探一次（不带 response_format，仍限制探测输出）。
    // 这一路成功说明地址、密钥、模型都对，只是结构化输出不被支持。
    if (outcome.kind === 'failed' && isClientRejection(outcome.error)) {
      logger.warn('ai 连接测试：结构化请求被拒，改用最小请求复测', {
        status: outcome.error.httpStatus ?? null,
      });
      const plain = await callChatCompletion({ ...base, mode: 'none', maxOutputTokens: null });
      if (plain.kind !== 'failed') {
        mode = 'none';
        structuredMode = 'json_object';
      }
      outcome = plain.kind === 'failed' ? outcome : plain;
    }
    const latencyMs = transport.nowMs() - startedAt;

    if (outcome.kind === 'ok') {
      return {
        ok: true,
        capabilities: capabilities(mode === 'json_schema'),
        model: outcome.model,
        latencyMs,
        error: null,
      };
    }
    if (outcome.kind === 'cancelled') {
      return {
        ok: false,
        capabilities: capabilities(false),
        model: config.model,
        latencyMs,
        error: {
          provider: config.providerId,
          status: 'cancelled',
          error: aiError('cancelled', '连接测试已取消', { provider: config.providerId }),
          durationMs: latencyMs,
        },
      };
    }
    return {
      ok: false,
      capabilities: capabilities(false),
      model: config.model,
      latencyMs,
      error: { provider: config.providerId, status: 'failed', error: outcome.error, durationMs: latencyMs },
    };
  };

  return {
    testConnection,
    previewMaterials,
    generateStructured,
    generateBatch,
    configure,
    getConfig,
    invalidateCache: (cacheKey?: string) => cache.invalidate(cacheKey),
    cacheSize: () => cache.size(),
  };
}
