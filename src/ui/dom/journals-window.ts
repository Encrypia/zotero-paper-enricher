import type { JournalCatalogEntry } from '../../ui/journal-catalog.js';
import { formatFetchedAt, renderQuartileCell } from '../display.js';
import type { DomDocument, DomElement } from './dom-types.js';
import { requireElement } from './dom-types.js';
import { createElement } from './shared.js';
import { NO_SORT, applySort, attachSortableHeaders, type SortState } from './table-sort.js';

/**
 * 「期刊信息」窗口的 DOM 绑定。
 *
 * 只负责画表格与转发按钮点击；查询与写入由 `app/windows/journals.ts` 完成，
 * 因此这里不依赖任何服务。
 */
export interface JournalsWindowOptions {
  doc: DomDocument;
  onReload: () => void;
  onFillMissing?: () => void;
  onUpdateAll: () => void;
  onCancel: () => void;
  /** 删除单个期刊的本地记录。 */
  onRemove?: (entry: JournalCatalogEntry) => void;
  /** 清除全部本地期刊记录（调用前已经过二次确认）。 */
  onClearAll?: () => void;
  /** 把某个期刊加入 / 移出 Top 名单。 */
  onToggleTop?: (entry: JournalCatalogEntry, inList: boolean) => void;
  /** 确认框；缺省用窗口自带的 confirm。 */
  confirm?: (message: string) => boolean;
}

/** 「一键清除」的确认文案：不可逆操作要说清后果。 */
export const CLEAR_JOURNALS_CONFIRM =
  '这会完全清除本地期刊的信息，以后需要重新查询。确定要清除全部期刊记录吗？';

export interface JournalsViewModel {
  entries: JournalCatalogEntry[];
  metricTemplate?: string | null;
  statusLine: string;
  busy: boolean;
  /** 忙碌时能否「停止」；一键清除这类不可中断的操作传 false。 */
  cancellable?: boolean;
  progress: { completed: number; total: number };
}

export interface JournalsWindowHandle {
  render(model: JournalsViewModel): void;
}

/** 列与排序键一一对应，顺序与 xhtml 表头一致。 */
const COLUMNS = [
  { key: 'title', label: '期刊' },
  { key: 'aliases', label: '简称 / 别名' },
  { key: 'issn', label: 'ISSN' },
  { key: 'quartile', label: '分区' },
  { key: 'impactFactor', label: 'IF' },
  { key: 'top', label: 'Top' },
  { key: 'updatedAt', label: '更新时间' },
] as const;

function sortValue(entry: JournalCatalogEntry, key: string): string | number | null {
  switch (key) {
    case 'title': return entry.title ?? entry.journalKey;
    case 'aliases': return entry.aliases.length ? entry.aliases.join('、') : null;
    case 'issn': return entry.issn ?? entry.issnL ?? null;
    case 'quartile': return entry.quartile ?? null;
    case 'impactFactor': return entry.impactFactor;
    case 'top': return entry.top === true ? 1 : 0;
    case 'updatedAt': return entry.updatedAt ?? null;
    default: return null;
  }
}

export function mountJournalsWindow(options: JournalsWindowOptions): JournalsWindowHandle {
  const doc = options.doc;
  const status = requireElement(doc, 'config-status');
  const rows = requireElement(doc, 'rows');
  const progress = requireElement(doc, 'progress');
  const reload = doc.getElementById('btn-fill-missing') ?? requireElement(doc, 'btn-reload');
  const updateAll = requireElement(doc, 'btn-update-all');
  const clearAll = doc.getElementById('btn-clear-all');
  const cancel = requireElement(doc, 'btn-cancel');
  const rendered = new Map<string, { entry: JournalCatalogEntry; node: DomElement; cells: DomElement[]; remove: DomElement; topButton: DomElement; template?: string | null; signature?: string }>();
  let order = '';
  let sort: SortState = NO_SORT;
  let lastModel: JournalsViewModel | null = null;
  /** 表头改动后重画最近一次模型；对象返回前先占位，避免 TDZ。 */
  let rerender: (() => void) | null = null;
  const scroller = doc.getElementById('scroller');
  let keepTop = 0;
  /** 空列表时的占位行：有真实条目后必须移除，否则会多出一行。 */
  let placeholder: DomElement | null = null;

  reload.addEventListener('click', () => (options.onFillMissing ?? options.onReload)());
  updateAll.addEventListener('click', () => options.onUpdateAll());
  cancel.addEventListener('click', () => options.onCancel());
  // 一键清除不可逆：先二次确认，取消就什么都不做。
  clearAll?.addEventListener('click', () => {
    const ask = options.confirm ?? (() => true);
    if (!ask(CLEAR_JOURNALS_CONFIRM)) return;
    options.onClearAll?.();
  });

  // 表头点击：正序 → 倒序 → 取消；排序结果直接作用在渲染顺序上。
  const headerRow = doc.getElementById('head');
  if (headerRow) {
    attachSortableHeaders({
      doc,
      headerRow,
      columns: COLUMNS,
      onChange: (state) => {
        sort = state;
        order = '';
        rerender?.();
      },
    });
  }

  const cell = (text: string, tone: 'value' | 'empty' | 'partial' = 'value'): DomElement => {
    const element = createElement(doc, 'td', { text });
    element.className = `cell cell-${tone}`;
    return element;
  };

  const handle: JournalsWindowHandle = {
    render(model) {
      lastModel = model;
      // 记住滚动位置：更新期间表格内容会变化，不能让视图自己跳回顶部或别的行。
      keepTop = scroller?.scrollTop ?? 0;
      status.textContent = model.statusLine;
      status.title = model.statusLine;
      reload.disabled = model.busy;
      updateAll.disabled = model.busy || model.entries.length === 0;
      if (clearAll) clearAll.disabled = model.busy || model.entries.length === 0;
      cancel.disabled = !model.busy || model.cancellable === false;
      progress.textContent = `${model.progress.completed}/${model.progress.total}`;
      const meter = doc.getElementById('progress-meter');
      meter?.setAttribute('max', String(Math.max(1, model.progress.total)));
      meter?.setAttribute('value', String(model.progress.completed));
      progress.setAttribute('aria-valuenow', String(model.progress.total ? Math.round(model.progress.completed / model.progress.total * 100) : 0));

      if (!model.entries.length) {
        rows.replaceChildren();
        rendered.clear();
        order = '';
        placeholder = null;
        const empty = createElement(doc, 'td', { text: '还没有收录任何期刊；先跑一次「条目信息补全」即可。' });
        empty.setAttribute('colspan', '8');
        empty.className = 'cell cell-empty';
        const tr = createElement(doc, 'tr');
        tr.append(empty);
        rows.append(tr);
        placeholder = tr;
        return;
      }
      // 从"空列表占位行"过渡到真实行：一次性清掉占位，只在首次载入时发生。
      if (placeholder) {
        placeholder = null;
        rendered.clear();
        order = '';
        rows.replaceChildren();
      }

      const entries = applySort(model.entries, sort, sortValue);
      // 逐单元格就地更新：不删节点、不改行数时表格高度不变，滚动位置自然稳定。
      const setText = (element: DomElement, text: string, tone: 'value' | 'empty' | 'partial', title?: string): void => {
        if (element.textContent !== text) element.textContent = text;
        const className = `cell cell-${tone}`;
        if (element.className !== className) element.className = className;
        if (title !== undefined && element.title !== title) element.title = title;
      };
      for (const entry of entries) {
        const previous = rendered.get(entry.journalKey);
        // 更新期间禁用按钮，避免与写入交叉。
        if (previous) {
          previous.remove.disabled = model.busy;
          previous.topButton.disabled = model.busy;
        }
        const quartileText = entry.systemMetrics?.length
          ? renderQuartileCell(entry.systemMetrics, { status: 'success', error: null, note: null }, model.metricTemplate).text
          : entry.quartile ?? '—';
        const signature = JSON.stringify([
          entry.title, entry.aliases, entry.issn, entry.issnL, quartileText,
          entry.impactFactor, entry.top, entry.updatedAt,
        ]);
        if (previous?.signature === signature && previous.template === model.metricTemplate) continue;
        let tr = previous?.node ?? null;
        let target = previous?.cells ?? null;
        let removeButton = previous?.remove ?? null;
        let topButton = previous?.topButton ?? null;
        if (!tr || !target || !removeButton || !topButton) {
          tr = createElement(doc, 'tr');
          target = [cell(''), cell(''), cell(''), cell(''), cell(''), cell(''), cell(''), cell('')];
          // 操作列：先「加入 Top / 移出 Top」，再「删除」（删除只删本地记录，不动条目字段）。
          topButton = createElement(doc, 'button', { text: '加入 Top' });
          topButton.setAttribute('type', 'button');
          topButton.setAttribute('aria-label', `把 ${entry.title ?? entry.journalKey} 加入或移出 Top 名单`);
          topButton.addEventListener('click', () => {
            const current = rendered.get(entry.journalKey)?.entry ?? entry;
            options.onToggleTop?.(current, current.top !== true);
          });
          removeButton = createElement(doc, 'button', { text: '删除' });
          removeButton.setAttribute('type', 'button');
          removeButton.setAttribute('aria-label', `删除期刊 ${entry.title ?? entry.journalKey} 的本地记录`);
          removeButton.addEventListener('click', () => options.onRemove?.(rendered.get(entry.journalKey)?.entry ?? entry));
          target[7]!.className = 'cell cell-actions';
          target[7]!.append(topButton, removeButton);
          tr.append(...target);
          tr.setAttribute('data-key', entry.journalKey);
        }
        setText(target[0]!, entry.title ?? entry.journalKey, 'value');
        setText(target[1]!, entry.aliases.length ? entry.aliases.join('、') : '无', entry.aliases.length ? 'value' : 'empty');
        setText(target[2]!, entry.issn ?? entry.issnL ?? '—', entry.issn ?? entry.issnL ? 'value' : 'empty');
        setText(target[3]!, quartileText, entry.quartile ? 'value' : 'empty', quartileText);
        setText(target[4]!, entry.impactFactor === null ? '—' : entry.impactFactor.toFixed(1), entry.impactFactor === null ? 'empty' : 'value');
        setText(target[5]!, entry.top === true ? '🔥' : '', entry.top === true ? 'value' : 'empty');
        setText(target[6]!, entry.updatedAt ? formatFetchedAt(entry.updatedAt) : '时间未知', entry.updatedAt ? 'value' : 'empty');
        removeButton.disabled = model.busy;
        topButton.textContent = entry.top === true ? '移出 Top' : '加入 Top';
        topButton.disabled = model.busy;
        rendered.set(entry.journalKey, { entry, node: tr, cells: target, remove: removeButton, topButton, template: model.metricTemplate, signature });
      }
      const nextOrder = JSON.stringify(entries.map(entry => entry.journalKey));
      if (order !== nextOrder) {
        // 用 append 搬运已有节点（顺序即参数顺序），中间不会出现空表格。
        const keys = new Set(entries.map(entry => entry.journalKey));
        const nodes = entries.map(entry => rendered.get(entry.journalKey)!.node);
        if ([...rendered.keys()].some(key => !keys.has(key))) rows.replaceChildren(...nodes);
        else rows.append(...nodes);
        for (const key of rendered.keys()) if (!keys.has(key)) rendered.delete(key);
        order = nextOrder;
      }
      // 兜底：无论浏览器怎么处理重排，都把表格容器的滚动位置还原。
      if (scroller && scroller.scrollTop !== keepTop) scroller.scrollTop = keepTop;
    },
  };
  // 排序点击时用「最近一次模型」重画；这里在返回前把句柄接上。
  rerender = () => { if (lastModel) handle.render(lastModel); };
  return handle;
}
