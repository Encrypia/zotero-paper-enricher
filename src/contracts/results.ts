import type { ProviderError } from './errors.js';
import type { Provenance } from './provenance.js';
import type { OutcomeStatus } from './status.js';

/**
 * 一次来源尝试的记录。任何来源失败都必须留下 attempt，禁止静默丢弃。
 */
export interface ProviderAttempt {
  provider: string;
  status: OutcomeStatus;
  error: ProviderError | null;
  durationMs: number | null;
  /** v1.1.1：补充说明，例如"该来源在本批次被限流跳过"。 */
  note?: string | null;
  /** v1.1.1：true 表示因限流/权限等原因未真正发起请求。 */
  skipped?: boolean;
}

/**
 * 所有外部服务调用的统一返回形状。
 *
 * 不变量（由 create* 工厂保证，测试会校验）：
 * - value 只在 success / partial 时非 null；
 * - error 只在 failed / cancelled 时非 null；
 * - provenance 在 success / partial 时非 null。
 */
export interface ProviderResult<T> {
  status: OutcomeStatus;
  value: T | null;
  provenance: Provenance | null;
  error: ProviderError | null;
  attempts: ProviderAttempt[];
  /** partial 或不确定结果的说明；无说明为 null。 */
  note: string | null;
}

export function notRequested<T>(attempts: ProviderAttempt[] = []): ProviderResult<T> {
  return { status: 'not_requested', value: null, provenance: null, error: null, attempts, note: null };
}

export function notFound<T>(attempts: ProviderAttempt[] = [], note: string | null = null): ProviderResult<T> {
  return { status: 'not_found', value: null, provenance: null, error: null, attempts, note };
}

export function succeeded<T>(
  value: T,
  provenance: Provenance,
  attempts: ProviderAttempt[] = [],
): ProviderResult<T> {
  return { status: 'success', value, provenance, error: null, attempts, note: null };
}

export function partial<T>(
  value: T,
  provenance: Provenance,
  note: string,
  attempts: ProviderAttempt[] = [],
): ProviderResult<T> {
  if (!note.trim()) throw new TypeError('partial 结果必须说明覆盖或不确定性');
  return { status: 'partial', value, provenance, error: null, attempts, note };
}

export function failed<T>(
  error: ProviderError,
  attempts: ProviderAttempt[] = [],
): ProviderResult<T> {
  return { status: 'failed', value: null, provenance: null, error, attempts, note: null };
}

export function cancelled<T>(attempts: ProviderAttempt[] = []): ProviderResult<T> {
  return { status: 'cancelled', value: null, provenance: null, error: null, attempts, note: null };
}

/** 判断结果是否满足契约不变量；导入的外部数据与 mock 都要先过这一关。 */
export function isValidProviderResult<T>(result: ProviderResult<T>): boolean {
  const usable = result.status === 'success' || result.status === 'partial';
  if (usable && result.value === null) return false;
  if (usable && result.provenance === null) return false;
  if (!usable && result.value !== null) return false;
  if (result.status === 'failed' && result.error === null) return false;
  if (result.status === 'partial' && !result.note?.trim()) return false;
  return true;
}
