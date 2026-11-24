import { currentWindow, type DomElement } from '../../ui/dom/dom-types.js';

/**
 * 外部浏览器交接窗口脚本。
 *
 * 作用：出版社在内置浏览器里过不了验证时，明确告诉用户"要在外部浏览器里用 Connector 保存"，
 * 并轮询该条目是否已经挂上新 PDF；检测到就提示并自动关闭，避免用户忘了关或重复操作。
 */

export interface HandoffWindowArgs {
  title: string;
  doi: string | null;
  /** 在系统浏览器里打开该文献（由打开方注入，避免本窗口直接依赖 Zotero 全局）。 */
  openInBrowser?: () => void;
  /** 当前条目已有多少个 PDF 附件（用于判断是否导入了新的）。 */
  pdfCount?: () => number | Promise<number>;
  /** 轮询间隔，默认 2000ms。 */
  pollMs?: number;
  /** 窗口关闭时通知打开方（排队用），只会调用一次。 */
  onClose?: () => void;
  /** 订阅 Connector 已保存 PDF 的事件；返回取消订阅函数。 */
  subscribeImported?: (onImported: () => void) => () => void;
  /** 结果回传：saved=已导入，skipped=找不到跳过；只会调用一次。 */
  onResolve?: (result: 'saved' | 'skipped') => void;
}

const win = currentWindow();
const doc = win?.document;
const args = (win?.arguments?.[0] as HandoffWindowArgs | undefined) ?? null;

const el = (id: string): DomElement | null => doc?.getElementById(id) ?? null;

function setText(id: string, text: string): void {
  const node = el(id);
  if (node) node.textContent = text;
}

if (args) setText('handoff-title', args.title || '（未命名条目）');
setText('handoff-doi', args?.doi || '—');

el('btn-open')?.addEventListener('click', () => {
  try {
    args?.openInBrowser?.();
    setText('status', '已在浏览器中打开；请用 Connector 保存 PDF。');
  } catch (error) {
    setText('status', `打开失败：${(error as Error).message}`);
  }
});

let closedNotified = false;
const notifyClosed = (): void => {
  if (closedNotified) return;
  closedNotified = true;
  try {
    args?.onClose?.();
  } catch {
    // 通知失败不影响关窗。
  }
};
win?.addEventListener?.('unload', () => {
  resolveOnce('skipped');
  notifyClosed();
});

el('btn-done')?.addEventListener('click', () => {
  resolveOnce('saved');
  notifyClosed();
  win?.close?.();
});
el('btn-skip')?.addEventListener('click', () => {
  resolveOnce('skipped');
  notifyClosed();
  win?.close?.();
});

let resolved = false;
const resolveOnce = (result: 'saved' | 'skipped'): void => {
  if (resolved) return;
  resolved = true;
  try {
    args?.onResolve?.(result);
  } catch {
    // 回传失败不影响关窗。
  }
};

const markImported = (): void => {
  resolveOnce('saved');
  setText('status', '已检测到 Connector 导入的 PDF，窗口即将关闭。');
  el('status')?.setAttribute('class', 'ok');
  notifyClosed();
  setTimeout(() => win?.close?.(), 1200);
};
try {
  args?.subscribeImported?.(markImported);
} catch {
  // 订阅失败时仍靠轮询兜底。
}

const baseline = (() => {
  try {
    return args?.pdfCount?.() ?? 0;
  } catch {
    return 0;
  }
})();

let ticks = 0;
const timer = setInterval(() => {
  void (async () => {
  ticks += 1;
  let count = baseline;
  try {
    const raw = args?.pdfCount?.();
    const asPromise = raw as unknown as Promise<number> | undefined;
    const resolved = raw !== undefined && typeof (asPromise as { then?: unknown })?.then === 'function'
      ? await (asPromise as Promise<number>)
      : (raw as number | undefined);
    count = resolved ?? baseline;
  } catch {
    // 读取失败时继续等，不误报成功。
  }
  if (count > baseline) {
    setText('status', `已检测到导入的 PDF（共 ${count} 个附件），窗口即将关闭。`);
    const node = el('status');
    node?.setAttribute('class', 'ok');
    clearInterval(timer);
    setTimeout(() => {
      notifyClosed();
      win?.close?.();
    }, 1500);
    return;
  }
  // 90 秒仍未检测到就停下轮询，窗口留着让用户决定。
  if (ticks >= 90) {
    clearInterval(timer);
    setText('status', '仍未检测到 PDF。若已保存，请点「已完成」；若失败，可在浏览器里重试。');
  }
  })();
}, Math.max(1000, args?.pollMs ?? 2000));
