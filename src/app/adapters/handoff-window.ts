import type { RuntimeZotero } from '../runtime.js';
import type { HandoffWindowArgs } from '../windows/handoff.js';

/**
 * 打开"需在外部浏览器完成"的交接窗口。
 *
 * 一次只开一个：后来的请求排队，等前一个窗口关闭后再开，
 * 避免用户同时被多个确认窗口打断。
 */

export interface HandoffPayload {
  title: string;
  itemKey?: string;
  subscribeImported?: (onImported: () => void) => () => void;
  doi: string | null;
  openInBrowser: () => void;
  pdfCount: () => number;
}

const queue: HandoffPayload[] = [];
let active = false;
let pending: { resolve: (result: 'saved' | 'skipped') => void } | null = null;

/** 等当前交接窗口给出结果（保存 / 跳过 / 关窗）。没有窗口时立刻返回 skipped。 */
export async function waitForHandoff(): Promise<'saved' | 'skipped'> {
  // 窗口可能还在队列里或正在创建：先等它出现，避免秒返回 skipped 导致
  // 批次跳过本条并并行弹出多个窗口。
  for (let i = 0; i < 30 && !pending; i += 1) {
    if (!active && queue.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!pending) return 'skipped';
  return new Promise((resolve) => {
    const original = pending!.resolve;
    pending = { resolve: (result) => { original(result); resolve(result); } };
  });
}

function pump(zotero: RuntimeZotero): void {
  if (active) return;
  const next = queue.shift();
  if (!next) return;
  const win = zotero.getMainWindow?.() as
    | { openDialog?: (url: string, name: string, features: string, ...args: unknown[]) => unknown }
    | null;
  if (!win?.openDialog) return;
  const args: HandoffWindowArgs = {
    title: next.title,
    doi: next.doi,
    openInBrowser: next.openInBrowser,
    pdfCount: next.pdfCount,
    pollMs: 2000,
    subscribeImported: next.subscribeImported,
    onClose: () => {
      active = false;
      pending = null;
      pump(zotero);
    },
  };
  active = true;
  const finished = new Promise<'saved' | 'skipped'>((resolve) => {
    pending = { resolve };
  });
  void finished;
  win.openDialog(
    'chrome://paper-enricher/content/handoff.xhtml',
    'pe-handoff',
    'chrome,centerscreen,resizable=no,width=560,height=300',
    args,
  );
}

export function openHandoffWindow(zotero: RuntimeZotero, payload: HandoffPayload): void {
  queue.push(payload);
  pump(zotero);
}
