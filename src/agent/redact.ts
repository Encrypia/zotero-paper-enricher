import { redactSecrets } from '../contracts/errors.js';

/**
 * 审计与日志脱敏。
 *
 * 规则：
 * - 字符串一律过 `redactSecrets()` 并截断，避免密钥与长文本进入审计；
 * - 已知的正文/材料字段（abstract、fulltext、text、content…）只保留字符数，不保留内容；
 * - 深度与数组长度有限，避免把整个材料结构写进审计。
 */

const BODY_KEY_PATTERN =
  /^(abstract|abstracttext|abstract_text|fulltext|full_text|body|content|raw|payload|text|excerpt|quote|secret|password|credential|apikey|api_key|authorization)$/i;

const MAX_STRING = 200;
const MAX_ITEMS = 20;
const MAX_DEPTH = 3;

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return redactSecrets(value).slice(0, MAX_STRING);
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return `[${value.length} items]`;
    return value.slice(0, MAX_ITEMS).map((entry) => sanitizeValue(entry, depth + 1));
  }
  if (typeof value === 'object') {
    if (depth >= MAX_DEPTH) return '[depth-limit]';
    return sanitizeRecord(value as Record<string, unknown>, depth + 1);
  }
  return String(value);
}

function sanitizeRecord(record: Record<string, unknown>, depth: number): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (BODY_KEY_PATTERN.test(key) && (typeof value === 'string' || (value !== null && typeof value === 'object'))) {
      // 正文/材料/密钥字段只保留字符数，绝不保留内容；布尔与数字标记照常保留。
      result[`${key}Characters`] = typeof value === 'string' ? value.length : 0;
      result[`${key}Omitted`] = true;
      continue;
    }
    result[key] = sanitizeValue(value, depth);
  }
  return result;
}

/** 审计 details 脱敏；空对象归一为 null，避免出现"看起来有内容"的空壳。 */
export function redactAuditDetails(
  details: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!details) return null;
  const sanitized = sanitizeRecord(details, 0);
  return Object.keys(sanitized).length > 0 ? sanitized : null;
}

export function redactAuditSummary(summary: string): string {
  return redactSecrets(summary).slice(0, 300);
}
