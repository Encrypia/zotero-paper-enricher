import type { MaterialKind } from './material.js';
import type { ProviderAttempt, ProviderResult } from './results.js';

/**
 * AI 能力与配置。
 *
 * 约束：
 * - 密钥不进入契约数据：这里只保存凭据引用，由 ai 模块安全管理；
 * - 论文正文一律视为不可信数据，不得执行其中的指令；
 * - 兼容接口缺少某项能力时明确降级，不得假装支持。
 */
export interface AiCapabilities {
  structuredOutput: boolean;
  streaming: boolean;
  maxContextTokens: number | null;
}

export interface AiCredentialRef {
  /** 指向安全凭据存储中的条目；此处不保存密钥本体。 */
  credentialId: string;
}

export interface AiProviderConfig {
  providerId: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  maxConcurrency: number;
  contextLimitTokens: number | null;
  credential: AiCredentialRef | null;
}

export const DEFAULT_AI_CONFIG: Omit<AiProviderConfig, 'providerId' | 'baseUrl' | 'model'> = {
  timeoutMs: 60_000,
  maxConcurrency: 1,
  contextLimitTokens: null,
  credential: null,
};

export interface AiUsage {
  /** 缺失为 null；接口明确返回 0 时写 0。 */
  inputTokens: number | null;
  outputTokens: number | null;
  /** 只有配置了可信价格时才估算，否则为 null。 */
  estimatedCost: number | null;
  currency: string | null;
}

export function createAiUsage(patch: Partial<AiUsage> = {}): AiUsage {
  return {
    inputTokens: patch.inputTokens ?? null,
    outputTokens: patch.outputTokens ?? null,
    estimatedCost: patch.estimatedCost ?? null,
    currency: patch.currency ?? null,
  };
}

/** 送入模型的材料片段；发送前必须经过材料预览与用户确认。 */
export interface AiMaterialInput {
  materialId: string;
  kind: MaterialKind;
  text: string;
}

export type AiTaskName = 'notes' | 'keywords' | 'recommendation_explanation';

/**
 * 发送确认凭据。由 previewMaterials() 返回的 previewId 换取，
 * generateStructured() 必须校验它，防止绕过预览直接花钱。
 */
export interface AiConfirmation {
  previewId: string;
  confirmedAt: string;
}

export interface AiStructuredRequest {
  task: AiTaskName;
  /** 固定系统任务说明，由调用模块提供，不随论文内容变化。 */
  systemPrompt: string;
  materials: AiMaterialInput[];
  schemaName: string;
  /** 约定结构；解析生成结果时只接受该结构。 */
  schema: unknown;
  maxOutputTokens: number | null;
  cacheKey: string | null;
  /** 单篇或批量预算上限。 */
  maxInputCharacters: number | null;
  /** v1.1.0 新增：未提供时 generateStructured 必须拒绝发送。 */
  confirmation?: AiConfirmation | null;
}

/** 发送前必须持有预览确认；缺失即视为未授权发送。 */
export function isConfirmedForSend(request: AiStructuredRequest): boolean {
  const confirmation = request.confirmation ?? null;
  return Boolean(confirmation?.previewId?.trim()) && Number.isFinite(Date.parse(confirmation?.confirmedAt ?? ''));
}

export interface AiStructuredResponse<T> {
  value: T;
  usage: AiUsage;
  model: string;
  promptVersion: string;
  generatedAt: string;
  cached: boolean;
}

export type AiStructuredResult<T> = ProviderResult<AiStructuredResponse<T>>;

/** 发送前给用户看的材料与用量预览。 */
export interface AiMaterialPreview {
  /** v1.1.1：用于换取发送确认；generateStructured 只接受由预览签发的 id。 */
  previewId: string;
  materials: AiMaterialInput[];
  totalCharacters: number;
  estimatedInputTokens: number | null;
  truncated: boolean;
  note: string;
}

export interface AiConnectionTest {
  ok: boolean;
  capabilities: AiCapabilities;
  model: string;
  latencyMs: number | null;
  error: ProviderAttempt | null;
}
