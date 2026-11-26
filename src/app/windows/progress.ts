import { currentWindow, type DomElement } from '../../ui/dom/dom-types.js';

/**
 * 「查找全文」进度窗口脚本。
 *
 * 打开方持有一个可变的 `state` 对象，本窗口每 300ms 读取并重绘：
 *   state.rows: [{ id, label, status: 'pending'|'ok'|'failed', text, cancel: boolean }]
 *   state.cancelled: 整体取消
 *   state.done: 全部结束（启用「关闭」）
 * 行内 × 把该行 `cancel` 置 true，打开方读到后结束该条目。
 */

export interface ProgressRow {
  id: number;
  label: string;
  status: 'pending' | 'ok' | 'failed';
  text: string;
  cancel?: boolean;
}

export interface ProgressArgs {
  title?: string;
  state: { rows: ProgressRow[]; cancelled: boolean; cancelledIds: number[]; done: boolean };
  /** 行内取消：直接通知打开方（同进程调用，立即生效）。 */
  cancelRow?: (id: number) => void;
  /** 整体取消。 */
  cancelAll?: () => void;
}

const win = currentWindow();
const doc = win?.document;
const args = (win?.arguments?.[0] as ProgressArgs | undefined) ?? null;

const el = (id: string): DomElement | null => doc?.getElementById(id) ?? null;
const list = el('list');

function render(): void {
  if (!args || !list || !doc) return;
  const state = args.state;
  list.replaceChildren();
  for (const row of state.rows) {
    const line = doc.createElement('div');
    line.className = `row${row.status !== 'pending' || row.cancel ? ' done' : ''}`;
    line.setAttribute('data-state', row.status);
    line.setAttribute('data-row-id', String(row.id));
    const label = doc.createElement('span');
    label.className = 'label';
    label.textContent = row.label;
    const text = doc.createElement('span');
    text.className = 'text';
    text.textContent = row.text;
    const icon = doc.createElement('span');
    icon.className = 'icon';
    icon.textContent = row.status === 'ok' ? '✓' : row.status === 'failed' ? '✗' : '…';
    const cancel = doc.createElement('button');
    cancel.className = 'cancel';
    cancel.setAttribute('type', 'button');
    cancel.setAttribute('title', '取消这一条');
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => {
      row.cancel = true;
      row.status = 'failed';
      row.text = '已取消';
      state.cancelledIds.push(row.id);
      try {
        args?.cancelRow?.(row.id);
      } catch {
        // 回调失败时仍靠轮询兜底。
      }
      render();
    });
    // 结构：状态图标 | 名称 | 状态说明 | 取消
    const cell = doc.createElement('span');
    cell.append(cancel);
    line.append(icon, label, text, cell);
    list.append(line);
  }
  const done = state.rows.filter((row) => row.status !== 'pending').length;
  const total = state.rows.length;
  const stateNode = el('state');
  if (stateNode) {
    stateNode.textContent = state.cancelled ? '已取消' : `正在处理 ${done}/${total}`;
    stateNode.setAttribute('title', '点击跳到最上面的正在处理条目');
    stateNode.setAttribute('style', 'cursor:pointer;text-decoration:underline dotted');
  }
  const bar = el('bar');
  if (bar && total) bar.setAttribute('style', `width:${Math.round((done / total) * 100)}%`);
  const closeBtn = el('close') as (DomElement & { disabled?: boolean }) | null;
  if (closeBtn) closeBtn.disabled = !state.done;
  const cancelAll = el('cancel-all') as (DomElement & { disabled?: boolean }) | null;
  if (cancelAll) cancelAll.disabled = state.done;
}

el('state')?.addEventListener('click', () => {
  const rows = (list?.querySelectorAll?.('.row') ?? []) as unknown as ArrayLike<DomElement>;
  for (let index = 0; index < rows.length; index += 1) {
    const node = rows[index] as DomElement & { scrollIntoView?(options?: unknown): void; setAttribute(name: string, value: string): void };
    if (node?.getAttribute?.('data-state') !== 'pending') continue;
    try {
      node.scrollIntoView?.({ block: 'nearest' });
    } catch {
      // 不支持时忽略。
    }
    node.setAttribute('style', 'background:color-mix(in srgb, Highlight 25%, Canvas)');
    setTimeout(() => {
      try {
        node.setAttribute('style', '');
      } catch {
        // 节点可能已重建。
      }
    }, 1200);
    break;
  }
});

el('cancel-all')?.addEventListener('click', () => {
  if (!args) return;
  args.state.cancelled = true;
  try {
    args.cancelAll?.();
  } catch {
    // 同上。
  }
  render();
});
el('close')?.addEventListener('click', () => win?.close?.());

if (args?.title) {
  const titleNode = doc?.getElementById('state');
  if (titleNode) titleNode.textContent = args.title;
}

render();
setInterval(render, 300);
