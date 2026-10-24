/**
 * 从 `extra` 文本里读出一句 remark。
 *
 * 该行与 Ethereal Style 共用：只认 `remark:` 前缀，按行匹配（Linter 等插件会重排行）。
 * 只读，不写——写入仍由 notes 模块经 storage 完成。
 */
export function readRemarkLine(extra: string): string | null {
  if (!extra) return null;
  for (const line of extra.split(/\r?\n/)) {
    const match = /^\s*remark\s*[:：]\s*(.*)$/i.exec(line);
    if (match) {
      const value = (match[1] ?? '').trim();
      return value.length ? value : null;
    }
  }
  return null;
}
