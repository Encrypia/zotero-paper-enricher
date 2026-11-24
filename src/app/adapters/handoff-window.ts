import type { RuntimeZotero } from '../runtime.js';
import type { HandoffWindowArgs } from '../windows/handoff.js';

/**
 * 「需在外部浏览器完成」窗口的调度器。
 *
 * - 每个窗口绑定一个条目（itemKey），结果只回传给该条目；
 * - 可并行：上限由设置决定（1–3），默认 1（严格串行）；
 * - 关闭/保存/跳过都会释放槽位并推进队列。
 */

export interface HandoffPayload {
  title: string;
  itemKey?: string;
  doi: string | null;
  openInBrowser: () => void;
  pdfCount: () => number;
  subscribeImported?: (onImported: () => void) => () => void;
}

type Outcome = 'saved' | 'skipped';

const queue: HandoffPayload[] = [];
const resolvers = new Map<string, (result: Outcome) => void>();
let active = 0;
let limit = 1;

export function setHandoffConcurrency(value: number): void {
  limit = Math.min(3, Math.max(1, Math.trunc(value) || 1));
}

export function handoffConcurrency(): number {
  return limit;
}

function keyOf(payload: HandoffPayload): string {
  return payload.itemKey ?? `${payload.title}|${payload.doi ?? ''}`;
}

function openOne(zotero: RuntimeZotero, payload: HandoffPayload): void {
  const win = zotero.getMainWindow?.() as
    | { openDialog?: (url: string, name: string, features: string, ...args: unknown[]) => unknown }
    | null;
  if (!win?.openDialog) return;

  const key = keyOf(payload);
  let finished = false;
  const finish = (result: Outcome): void => {
    if (finished) return;
    finished = true;
    active -= 1;
    const resolve = resolvers.get(key);
    resolvers.delete(key);
    resolve?.(result);
    pump(zotero);
  };

  const args: HandoffWindowArgs = {
    title: payload.title,
    doi: payload.doi,
    openInBrowser: payload.openInBrowser,
    pdfCount: payload.pdfCount,
    pollMs: 2000,
    subscribeImported: payload.subscribeImported,
    onResolve: finish,
    onClose: () => finish('skipped'),
  };

  active += 1;
  const dialog = win.openDialog(
    'chrome://paper-enricher/content/handoff.xhtml',
    `pe-handoff-${key}`,
    'chrome,centerscreen,resizable=no,alwaysRaised=yes,width=580,height=320',
    args,
  ) as { focus?: () => void } | null | undefined;
  try {
    dialog?.focus?.();
  } catch {
    // 置顶失败不影响功能。
  }
}

function pump(zotero: RuntimeZotero): void {
  while (active < limit && queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    openOne(zotero, next);
  }
}

export function openHandoffWindow(zotero: RuntimeZotero, payload: HandoffPayload): void {
  queue.push(payload);
  pump(zotero);
}

/** 等某一个条目的窗口给出结果；窗口尚未创建时先等它出现。 */
export async function waitForHandoff(itemKey?: string): Promise<Outcome> {
  const key = itemKey ?? '';
  for (let i = 0; i < 30; i += 1) {
    if (resolvers.has(key)) break;
    if (active === 0 && queue.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const keyed = itemKey !== undefined && resolvers.has(key);
  // 上限：用户可能一直不理会窗口，不能让批次永远挂住。
  const TIMEOUT_MS = 180 * 1000;
  return new Promise<Outcome>((resolve) => {
    const timer = setTimeout(() => resolve('skipped'), TIMEOUT_MS);
    const done = (result: Outcome): void => {
      clearTimeout(timer);
      resolve(result);
    };
    if (keyed) {
      resolvers.set(key, done);
      return;
    }
    // 没有 itemKey（或没等到）：退化为任意一个窗口的结果。
    const first = resolvers.keys().next();
    if (first.done) {
      done('skipped');
      return;
    }
    const fallbackKey = first.value;
    resolvers.set(fallbackKey, done);
  });
}
