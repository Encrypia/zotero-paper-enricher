import { REMARK_FIELD, REMARK_MAX_LENGTH } from './types.js';

const REMARK_LINE = /^\s*remark\s*:\s*(.*)$/i;

export type RemarkAction = 'inserted' | 'filled' | 'overwritten' | 'unchanged' | 'occupied';

export interface RemarkMergeResult {
  action: RemarkAction;
  extra: string;
  /** 写入前已存在的一句话概括；没有该行或该行为空时为 null。 */
  existing: string | null;
}

/**
 * 一句话概括：去掉换行、只保留第一句、按长度截断。
 * remark 只放一句话，详细内容留在简记卡里。
 */
export function buildRemark(oneLine: string | null): string | null {
  if (typeof oneLine !== 'string') return null;
  let text = oneLine.replace(/[\s\u3000]+/g, ' ').trim();
  if (!text) return null;
  const firstSentence = /^(.+?[。！？!?；;])/.exec(text)?.[1];
  if (firstSentence && firstSentence.length < text.length) text = firstSentence;
  if (text.length > REMARK_MAX_LENGTH) text = `${text.slice(0, REMARK_MAX_LENGTH - 1)}…`;
  return text;
}

export function hasRemarkLine(extra: string | null): boolean {
  if (!extra) return false;
  return extra.split(/\r?\n/).some((line) => REMARK_LINE.test(line));
}

/** 读取已有 remark；没有该行或该行没有内容时返回 null。 */
export function parseRemark(extra: string | null): string | null {
  if (!extra) return null;
  for (const line of extra.split(/\r?\n/)) {
    const match = REMARK_LINE.exec(line);
    if (match) {
      const value = (match[1] ?? '').trim();
      return value ? value : null;
    }
  }
  return null;
}

interface ExtraLayout {
  lines: string[];
  separator: string;
  trailing: boolean;
}

function splitExtra(extra: string): ExtraLayout {
  const separator = extra.includes('\r\n') ? '\r\n' : '\n';
  const trailing = extra.endsWith('\n');
  const body = trailing ? extra.slice(0, -separator.length) : extra;
  return { lines: body === '' ? [] : body.split(/\r?\n/), separator, trailing };
}

function joinExtra(layout: ExtraLayout): string {
  const text = layout.lines.join(layout.separator);
  return layout.trailing ? `${text}${layout.separator}` : text;
}

/**
 * 合并 remark 行。
 *
 * 共享通道规则（与 Ethereal Style 共用 `extra` 的 `remark:`）：
 * - 只填空：已有非空内容时绝不覆盖，除非用户手动确认（confirmOverwrite）；
 * - 按行匹配而不是按位置，Linter 重排 `extra` 也能识别；
 * - 其它行原样保留，不做格式化，行尾风格沿用原值。
 */
export function mergeRemark(extra: string | null, remark: string, confirmOverwrite = false): RemarkMergeResult {
  const value = remark.trim();
  const original = extra ?? '';
  const layout = splitExtra(original);
  const index = layout.lines.findIndex((line) => REMARK_LINE.test(line));
  const existing = parseRemark(original);

  if (index >= 0) {
    if (existing !== null) {
      if (!confirmOverwrite) return { action: 'occupied', extra: original, existing };
      if (existing === value) return { action: 'unchanged', extra: original, existing };
      layout.lines[index] = `${REMARK_FIELD}: ${value}`;
      return { action: 'overwritten', extra: joinExtra(layout), existing };
    }
    layout.lines[index] = `${REMARK_FIELD}: ${value}`;
    return { action: 'filled', extra: joinExtra(layout), existing: null };
  }

  layout.lines.push(`${REMARK_FIELD}: ${value}`);
  return { action: 'inserted', extra: joinExtra(layout), existing: null };
}
