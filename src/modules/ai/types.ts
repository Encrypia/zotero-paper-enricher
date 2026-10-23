import type {
  AiMaterialPreview,
  AiProviderConfig,
  AiStructuredResponse,
  AiUsage,
} from '../../contracts/ai.js';
import type { ProviderError } from '../../contracts/errors.js';
import type { HttpClient } from '../../contracts/http.js';
import type { OutcomeStatus } from '../../contracts/status.js';

/** 可信单价；只有配置了它才估算费用。 */
export interface AiPricing {
  inputPer1kTokens: number;
  outputPer1kTokens: number;
  currency: string;
}

/**
 * 凭据提供者：按 credentialId 取回密钥本体。
 *
 * 密钥只在这里出现，由宿主（12）从安全存储读出；模块不持久化密钥，
 * 也不把密钥写进日志、错误或预览结果。
 */
export interface AiCredentialProvider {
  resolve(credentialId: string): Promise<string | null> | string | null;
}

/**
 * 契约缺口：`AiMaterialPreview` 没有 previewId，但确认流程需要它。
 * 这里用扩展类型补上，不改公共契约。
 */
export interface AiMaterialPreviewWithId extends AiMaterialPreview {
  previewId: string;
}

export interface AiBatchItemOutcome<T> {
  index: number;
  status: OutcomeStatus;
  response: AiStructuredResponse<T> | null;
  error: ProviderError | null;
  attempts: number;
  note: string | null;
}

export interface AiBatchResult<T> {
  items: AiBatchItemOutcome<T>[];
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: boolean;
  /** 只有全部条目都报告了用量才求和，否则为 null（缺失不等于 0）。 */
  usage: AiUsage;
}

export interface AiServiceOptions {
  http: HttpClient;
  credentialProvider?: AiCredentialProvider | null;
  config?: AiProviderConfig | null;
  pricing?: AiPricing | null;
  cacheCapacity?: number;
  previewTtlMs?: number;
  /** 注入的等待函数，测试用；默认响应取消信号。 */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  nowMs?: () => number;
  retryAfterFallbackMs?: number;
  retryBackoffMs?: number;
}
