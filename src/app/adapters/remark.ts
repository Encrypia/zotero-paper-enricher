import type { ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { ExtraFieldStore } from '../../contracts/storage.js';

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

/**
 * 读取条目已有的简记：`extra` 里的 `remark:` 行。
 *
 * 该行其他插件（Ethereal Style、Zotero Style 的“简记”列/AI 生成简记）也在写，
 * 所以别的插件生成的简记可以直接继承；读不到或没有 extra 通道时返回 null。
 */
export async function inheritRemark(
  store: ExtraFieldStore | undefined,
  item: ItemRef,
  ctx: JobContext,
): Promise<string | null> {
  if (!store) return null;
  try {
    const result = await store.readExtra(item, ctx);
    if (result.status !== 'success' && result.status !== 'partial') return null;
    return readRemarkLine(result.value ?? '');
  } catch {
    return null;
  }
}
