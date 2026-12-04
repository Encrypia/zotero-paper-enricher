import type { RuntimeZotero } from '../runtime.js';
import type { ProgressArgs, ProgressRow, ProgressState } from '../windows/progress.js';

/**
 * 自绘「查找全文」进度窗口。
 *
 * 为什么要自绘：Zotero 原生 ProgressQueue 不支持行内按钮，也没法显示自定义状态，
 * 用户需要"每行一个 × 手动取消"。这里用一个可变 state 对象与窗口脚本通信。
 *
 * 取消必须**立刻生效**：窗口脚本点「取消」时通过 `onCancelRow` / `onCancelAll` 直接回调
 * 打开方（同进程），不再只靠 300ms 轮询去捞 `cancelledIds`——否则用户在等待外部浏览器
 * 或收尾结算阶段点取消，会像“点了没反应”。
 */
export interface ProgressHandle {
  addRow(item: { id: number; label: string; url?: string }): void;
  updateRow(id: number, status: ProgressRow['status'], text: string): void;
  /**
   * 取出一个“行内取消”的条目 id（没有则 null）。
   * 正常路径已由 `onCancelRow` 即时处理，这里保留给轮询兜底。
   */
  takeCancelled(): number | null;
  /** 用户点了整体「取消」。 */
  isCancelled(): boolean;
  /** 「跳过失败项目」当前是否勾选（打开方每个条目处理前读取）。 */
  skipFailed(): boolean;
  /** 全部结束：启用「关闭」按钮。 */
  finish(): void;
  /** 状态行下方的补充说明（空串清除）。 */
  note(text: string): void;
  close(): void;
}

export interface ProgressWindowOptions {
  /** 窗口打开时「跳过失败项目」的初始勾选状态。 */
  skipFailed?: boolean;
  /** 用户切换「跳过失败项目」时回调（用于持久化）。 */
  onSkipFailedChange?: (value: boolean) => void;
  /** 用户点了某行的「取消」：立即回调（不再只等轮询）。 */
  onCancelRow?: (id: number) => void;
  /** 用户点了整体「取消」：立即回调（用来立刻 abort 任务）。 */
  onCancelAll?: () => void;
  /** 点击行标题里的 DOI：在外部浏览器打开。 */
  openUrl?: (url: string) => void;
}

export function openProgressWindow(
  zotero: RuntimeZotero,
  title = '查找全文',
  options: ProgressWindowOptions = {},
): ProgressHandle {
  const state: ProgressState = {
    rows: [],
    cancelled: false,
    cancelledIds: [],
    done: false,
    skipFailed: options.skipFailed === true,
    note: '',
  };
  const args: ProgressArgs = {
    title,
    state,
    cancelRow: (id) => {
      if (!state.cancelledIds.includes(id)) state.cancelledIds.push(id);
      try {
        options.onCancelRow?.(id);
      } catch {
        // 回调失败时仍靠轮询兜底。
      }
    },
    cancelAll: () => {
      state.cancelled = true;
      try {
        options.onCancelAll?.();
      } catch {
        // 同上。
      }
    },
    openUrl: (url) => {
      try {
        options.openUrl?.(url);
      } catch {
        // 打开失败不影响进度窗口。
      }
    },
    onSkipFailedChange: (value) => {
      state.skipFailed = value === true;
      try {
        options.onSkipFailedChange?.(state.skipFailed);
      } catch {
        // 持久化失败不影响本次运行。
      }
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
      state.rows.push({ id: item.id, label: item.label, ...(item.url ? { url: item.url } : {}), status: 'pending', text: '' });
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
    skipFailed() {
      return state.skipFailed === true;
    },
    finish() {
      state.done = true;
    },
    note(text) {
      state.note = String(text ?? '');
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
