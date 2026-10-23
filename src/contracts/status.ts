/**
 * 统一结果状态。
 *
 * 约定：
 * - 数值缺失一律为 null，真实零值写 0，两者不得混用（例如被引次数 0 与未知 null）。
 * - 未发起为 not_requested；已开始未结束为 running；终态为其余五种。
 * - partial 表示拿到了部分结果（分页截断、字段缺失、来源部分失败），必须同时说明原因。
 */
export const OUTCOME_STATUSES = [
  'not_requested',
  'running',
  'success',
  'partial',
  'not_found',
  'failed',
  'cancelled',
] as const;

export type OutcomeStatus = (typeof OUTCOME_STATUSES)[number];

/** 未发起或进行中都不是终态，UI 与任务队列据此判断是否还要等待。 */
export function isTerminalStatus(status: OutcomeStatus): boolean {
  return status !== 'not_requested' && status !== 'running';
}

/** success 与 partial 都算“有可用结果”，但调用方仍须检查 partial 的覆盖说明。 */
export function hasUsableValue(status: OutcomeStatus): boolean {
  return status === 'success' || status === 'partial';
}

/** 判断任意字符串是否为合法状态，用于校验外部输入（配置、导入 JSON）。 */
export function isOutcomeStatus(value: unknown): value is OutcomeStatus {
  return typeof value === 'string' && (OUTCOME_STATUSES as readonly string[]).includes(value);
}
