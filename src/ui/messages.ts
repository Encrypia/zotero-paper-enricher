import type { ErrorCode, ProviderError } from '../contracts/errors.js';
import { redactSecrets } from '../contracts/errors.js';
import type { OutcomeStatus } from '../contracts/status.js';

/**
 * 面向用户的文案与脱敏。
 *
 * 规则：界面只显示经过脱敏、截断的单行说明；绝不把内部堆栈、绝对路径、
 * 服务实现细节（类名、函数名）当作普通提示。
 */
export type MessageTone = 'info' | 'success' | 'warning' | 'error';

export interface UiMessage {
  tone: MessageTone;
  text: string;
  /**
   * 归属区块。带区块的消息在设置窗口里显示在对应区块内，不再堆到页面顶部；
   * 省略表示全局消息（加载失败、恢复默认等）。
   */
  scope?: MessageScope;
}

export type MessageScope = 'ai' | 'preferences' | 'modules';

const STATUS_TEXT: Readonly<Record<OutcomeStatus, string>> = {
  not_requested: '未查询',
  running: '进行中',
  success: '已完成',
  partial: '部分完成',
  not_found: '未收录',
  failed: '失败',
  cancelled: '已取消',
};

export function describeStatus(status: OutcomeStatus): string {
  return STATUS_TEXT[status];
}

const CODE_TEXT: Readonly<Record<ErrorCode, string>> = {
  network_timeout: '网络超时',
  server_error: '来源服务器错误',
  rate_limited: '请求被限流',
  access_denied: '来源拒绝访问',
  not_found: '来源未收录',
  identity_mismatch: '身份不匹配，需要人工复核',
  invalid_response: '来源返回的数据无法解析',
  unsupported: '来源不支持该能力',
  cancelled: '已取消',
  unknown: '未知错误',
};

const STACK_HEADER = /^\s*(?:[A-Za-z]*Error|Exception)\s*:\s*/;
const STACK_FRAME = /^\s*at\s+/;
const ABSOLUTE_PATH = /(?:[A-Za-z]:\\[^\s'"]+|\/(?:home|Users|var|opt|tmp|root)\/[^\s'"]*)/g;
const MAX_USER_MESSAGE = 160;

/** 单行化 + 去堆栈 + 路径替换 + 密钥脱敏 + 截断。 */
export function sanitizeForUser(text: string, maxLength = MAX_USER_MESSAGE): string {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !STACK_FRAME.test(line));
  const first = lines[0] ?? '';
  let value = redactSecrets(first).replace(STACK_HEADER, '').replace(ABSOLUTE_PATH, '（内部路径已省略）');
  value = value.replace(/\s+/g, ' ').trim();
  if (value.length > maxLength) value = `${value.slice(0, maxLength - 1)}…`;
  return value;
}

/** 失败提示：错误码中文名 + 脱敏说明，不暴露堆栈。 */
export function describeError(error: ProviderError | null, fallback = '未知错误'): string {
  if (!error) return fallback;
  const detail = sanitizeForUser(error.message) || fallback;
  return `${CODE_TEXT[error.code]}：${detail}`;
}

export function infoMessage(text: string): UiMessage {
  return { tone: 'info', text };
}

export function successMessage(text: string): UiMessage {
  return { tone: 'success', text };
}

export function warningMessage(text: string): UiMessage {
  return { tone: 'warning', text };
}

export function errorMessage(text: string): UiMessage {
  return { tone: 'error', text: sanitizeForUser(text) };
}

/** 把消息归到某个区块（设置窗口据此就地显示）。 */
export function scopedMessage(message: UiMessage, scope: MessageScope): UiMessage {
  return { ...message, scope };
}

export function failureMessage(error: ProviderError | null, prefix = ''): UiMessage {
  const text = describeError(error);
  return { tone: 'error', text: prefix ? `${prefix}${text}` : text };
}

export const UI_TEXT = {
  emptyAbstract: '未找到原文摘要',
  emptyFulltext: '未找到可用全文',
  emptyCitations: '暂无引文记录',
  emptyMetrics: '未查到期刊指标',
  queriedNothing: '已查询，但没有数据',
  unknownValue: '未知',
  realZero: '0',
  needsReview: '需要人工复核',
  cancelled: '已取消',
  notQueried: '未查询',
  configDefault: '默认配置',
} as const;
