import { currentWindow, type DomElement } from '../../ui/dom/dom-types.js';

/**
 * 「查找全文」进度窗口脚本。
 *
 * 打开方持有一个可变的 `state` 对象，本窗口每 300ms 读取并重绘：
 *   state.rows: [{ id, label, status: 'pending'|'ok'|'failed'|'skipped', text, cancel: boolean }]
 *   state.cancelled: 整体取消
 *   state.skipFailed: 「跳过失败项目」（是否跳过手动取消过的黑名单）
 *   state.done: 全部结束（启用「关闭」）
 * 行内 × 把该行 `cancel` 置 true；点击通过 `cancelRow` 立即回调打开方。
 *
 * 注意：行节点是**复用**的，只有新增/删除行才动 DOM。以前每 300ms `replaceChildren`
 * 重建整个列表，用户点击「取消」时如果正好赶上重建，按钮被移除、click 不触发，
 * 表现就是“点了没反应”。
 */

export interface ProgressRow {
  id: number;
  label: string;
  /** 有 DOI 时点击标题打开外部浏览器。 */
  url?: string;
  status: 'pending' | 'ok' | 'failed' | 'skipped';
  text: string;
  cancel?: boolean;
}

export interface ProgressState {
  rows: ProgressRow[];
  cancelled: boolean;
  cancelledIds: number[];
  done: boolean;
  /** 「跳过失败项目」勾选状态；打开方每个条目处理前读取。 */
  skipFailed: boolean;
  /** 状态行下方的补充说明（如下载了但归不了位、跳过了黑名单等）。 */
  note: string;
}

export interface ProgressArgs {
  title?: string;
  state: ProgressState;
  /** 行内取消：直接通知打开方（同进程调用，立即生效）。 */
  cancelRow?: (id: number) => void;
  /** 整体取消。 */
  cancelAll?: () => void;
  /** 「跳过失败项目」被用户切换时回调（用于持久化）。 */
  onSkipFailedChange?: (value: boolean) => void;
  /** 点击行标题里的 DOI 链接：在外部浏览器打开。 */
  openUrl?: (url: string) => void;
}

interface RowNodes {
  line: DomElement;
  icon: DomElement;
  label: DomElement;
  text: DomElement;
  cancel: DomElement;
}

const win = currentWindow();
const doc = win?.document;
const args = (win?.arguments?.[0] as ProgressArgs | undefined) ?? null;

const el = (id: string): DomElement | null => doc?.getElementById(id) ?? null;
const list = el('list');
const skipFailed = el('skip-failed') as DomElement | null;

const nodes = new Map<number, RowNodes>();

function iconOf(status: ProgressRow['status']): string {
  if (status === 'ok') return '✓';
  if (status === 'failed') return '✗';
  if (status === 'skipped') return '–';
  return '…';
}

function createRowNode(row: ProgressRow): RowNodes | null {
  if (!doc) return null;
  const line = doc.createElement('div');
  line.className = 'row';
  line.setAttribute('data-row-id', String(row.id));
  const icon = doc.createElement('span');
  icon.className = 'icon';
  const label = doc.createElement('span');
  label.className = 'label';
  label.textContent = row.label;
  if (row.url) {
    label.setAttribute('data-url', row.url);
    label.setAttribute('title', '在外部浏览器打开 DOI');
    label.setAttribute('style', 'cursor:pointer;text-decoration:underline dotted;text-underline-offset:2px');
    label.addEventListener('click', () => {
      try {
        args?.openUrl?.(row.url!);
      } catch {
        // 打开失败不影响进度窗口。
      }
    });
  }
  const text = doc.createElement('span');
  text.className = 'text';
  const cancel = doc.createElement('button');
  cancel.className = 'cancel';
  cancel.setAttribute('type', 'button');
  cancel.setAttribute('title', '取消这一条');
  cancel.textContent = '取消';
  cancel.addEventListener('click', () => {
    const current = args?.state.rows.find((entry) => entry.id === row.id);
    if (!current) return;
    current.cancel = true;
    current.status = 'failed';
    current.text = '已取消';
    try {
      args?.cancelRow?.(current.id);
    } catch {
      // 回调失败时仍靠轮询兜底。
    }
    render();
  });
  const cell = doc.createElement('span');
  cell.append(cancel);
  line.append(icon, label, text, cell);
  list?.append(line);
  return { line, icon, label, text, cancel };
}

function refreshRowNode(node: RowNodes, row: ProgressRow): void {
  node.line.className = `row${row.status !== 'pending' || row.cancel ? ' done' : ''}`;
  node.line.setAttribute('data-state', row.status);
  node.icon.textContent = iconOf(row.status);
  node.text.textContent = row.text;
}

function render(): void {
  if (!args || !list || !doc) return;
  const state = args.state;
  if (skipFailed && skipFailed.checked !== state.skipFailed) skipFailed.checked = state.skipFailed === true;
  const present = new Set<number>();
  for (const row of state.rows) {
    present.add(row.id);
    let node = nodes.get(row.id);
    if (!node) {
      const created = createRowNode(row);
      if (!created) continue;
      node = created;
      nodes.set(row.id, node);
    }
    refreshRowNode(node, row);
  }
  for (const [id, node] of [...nodes]) {
    if (present.has(id)) continue;
    try {
      node.line.remove();
    } catch {
      // 节点可能已被窗口销毁。
    }
    nodes.delete(id);
  }
  const done = state.rows.filter((row) => row.status !== 'pending').length;
  const total = state.rows.length;
  const stateNode = el('state');
  if (stateNode) {
    stateNode.textContent = state.cancelled ? '已取消' : `正在处理 ${done}/${total}`;
    stateNode.setAttribute('title', '点击跳到最上面的正在处理条目');
    stateNode.setAttribute('style', 'cursor:pointer;text-decoration:underline dotted');
  }
  const noteNode = el('note');
  if (noteNode) {
    noteNode.textContent = state.note;
    noteNode.hidden = !state.note;
  }
  const bar = el('bar');
  if (bar && total) bar.setAttribute('style', `width:${Math.round((done / total) * 100)}%`);
  const closeBtn = el('close');
  if (closeBtn) closeBtn.disabled = !state.done;
  const cancelAll = el('cancel-all');
  if (cancelAll) cancelAll.disabled = state.done;
}

el('state')?.addEventListener('click', () => {
  const rows = (list?.querySelectorAll?.('.row') ?? []) as unknown as ArrayLike<DomElement>;
  for (let index = 0; index < rows.length; index += 1) {
    const node = rows[index] as DomElement;
    if (node?.getAttribute?.('data-state') !== 'pending') continue;
    try {
      node.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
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

skipFailed?.addEventListener('change', () => {
  if (!args) return;
  args.state.skipFailed = skipFailed.checked === true;
  try {
    args.onSkipFailedChange?.(args.state.skipFailed);
  } catch {
    // 持久化失败不影响本次运行。
  }
  render();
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
