import type { RuntimeZotero } from '../runtime.js';
import type { ProgressArgs, ProgressRow } from '../windows/progress.js';

/**
 * 自绘「查找全文」进度窗口。
 *
 * 为什么要自绘：Zotero 原生 ProgressQueue 不支持行内按钮，也没法显示自定义状态，
 * 用户需要"每行一个 × 手动取消"。这里用一个可变 state 对象与窗口脚本通信。
 */
export interface ProgressHandle {
  addRow(item: { id: number; label: string }): void;
  updateRow(id: number, status: ProgressRow['status'], text: string): void;
  /** 用户点了某行的 ×：返回该行 id（没有则 null）。 */
  takeCancelled(): number | null;
  /** 用户点了整体「取消」。 */
  isCancelled(): boolean;
  finish(): void;
  close(): void;
}

export function openProgressWindow(zotero: RuntimeZotero, title = '查找全文'): ProgressHandle {
  const state: ProgressArgs['state'] = { rows: [], cancelled: false, cancelledIds: [], done: false };
  const args: ProgressArgs = {
    title,
    state,
    cancelRow: (id) => {
      if (!state.cancelledIds.includes(id)) state.cancelledIds.push(id);
    },
    cancelAll: () => {
      state.cancelled = true;
    },
  };
  const win = zotero.getMainWindow?.() as
    | { openDialog?: (url: string, name: string, features: string, ...a: unknown[]) => unknown }
    | null;
  let dialog: { close?: () => void } | null = null;
  try {
    dialog = (win?.openDialog?.(
      'chrome://paper-enricher/content/progress.xhtml',
      'pe-fulltext-progress',
      'chrome,centerscreen,resizable=yes,width=720,height=420',
      args,
    ) ?? null) as { close?: () => void } | null;
  } catch {
    dialog = null;
  }

  return {
    addRow(item) {
      state.rows.push({ id: item.id, label: item.label, status: 'pending', text: '' });
    },
    updateRow(id, status, text) {
      const row = state.rows.find((entry) => entry.id === id);
      if (row) {
        row.status = status;
        row.text = text;
      }
    },
    takeCancelled() {
      const id = state.cancelledIds.shift();
      return id ?? null;
    },
    isCancelled() {
      return state.cancelled === true;
    },
    finish() {
      state.done = true;
    },
    close() {
      try {
        dialog?.close?.();
      } catch {
        // 关不掉就让用户手动关。
      }
    },
  };
}
