import { createElement } from './shared.js';
import type { DomDocument, DomElement } from './dom-types.js';

/**
 * 表格列排序：点击表头在「正序 → 倒序 → 取消」之间循环。
 *
 * 只做纯逻辑与表头渲染，排序结果由调用方拿去重排自己的行；空值与缺失值
 * 无论正序还是倒序都排在最后，避免「—」把表格顶部占满。
 */
export type SortDirection = 'asc' | 'desc';

export interface SortState {
  key: string | null;
  direction: SortDirection;
}

export const NO_SORT: SortState = { key: null, direction: 'asc' };

/** 点击同一列：无 → 正序 → 倒序 → 无；点击别的列从正序开始。 */
export function nextSortState(current: SortState, key: string): SortState {
  if (current.key !== key) return { key, direction: 'asc' };
  if (current.direction === 'asc') return { key, direction: 'desc' };
  return { key: null, direction: 'asc' };
}

/** 排序指示符；未参与排序时为空。 */
export function sortIndicator(state: SortState, key: string): string {
  if (state.key !== key) return '';
  return state.direction === 'asc' ? ' ▲' : ' ▼';
}

export type SortValue = string | number | null | undefined;

function isEmpty(value: SortValue): boolean {
  return value === null || value === undefined || (typeof value === 'string' && !value.trim());
}

/** 统一比较：数字按数值、字符串按本地化字典序（含数字感知）。 */
export function compareValues(left: SortValue, right: SortValue): number {
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  if (typeof left === 'number') return -1;
  if (typeof right === 'number') return 1;
  return String(left).localeCompare(String(right), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
}

/** 按状态排序（稳定排序，空值恒在最后）。 */
export function applySort<T>(
  rows: readonly T[],
  state: SortState,
  value: (row: T, key: string) => SortValue,
): T[] {
  if (!state.key) return [...rows];
  const key = state.key;
  const direction = state.direction === 'asc' ? 1 : -1;
  return [...rows].sort((left, right) => {
    const a = value(left, key);
    const b = value(right, key);
    if (isEmpty(a) && isEmpty(b)) return 0;
    if (isEmpty(a)) return 1;
    if (isEmpty(b)) return -1;
    return compareValues(a, b) * direction;
  });
}

export interface SortableColumn {
  key: string;
  label: string;
}

/**
 * 把一行表头变成可点击的排序标签。
 *
 * 传进来的 `headerRow` 是 `<thead><tr>`（xhtml 里带 id）；每个 `th` 的文本会被替换成
 * 一个 span 标签（**不是** `<button>`：共享 `controls.css` 给 button 加了 `!important`
 * 边框与底色，用按钮会显示成一排框），按钮文字随当前状态追加 ▲/▼。
 * 返回一个同步函数，用于在状态变化后刷新指示符。
 */
export function attachSortableHeaders(options: {
  doc: DomDocument;
  headerRow: DomElement;
  columns: readonly SortableColumn[];
  initial?: SortState;
  onChange: (state: SortState) => void;
}): () => void {
  const { doc, headerRow, columns } = options;
  let state: SortState = options.initial ?? NO_SORT;
  const buttons: Array<{ key: string; label: string; button: DomElement; cell: DomElement }> = [];

  const sync = (): void => {
    for (const entry of buttons) {
      entry.button.textContent = `${entry.label}${sortIndicator(state, entry.key)}`;
      entry.cell.setAttribute('aria-sort', state.key === entry.key ? (state.direction === 'asc' ? 'ascending' : 'descending') : 'none');
    }
  };

  const cells = headerRow.querySelectorAll?.('th') ?? [];
  cells.forEach((cell, index) => {
    const column = columns[index];
    if (!column) return;
    const label = column.label;
    cell.replaceChildren();
    const button = createElement(doc, 'span', { text: label, className: 'sort-header' });
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', '0');
    button.setAttribute('aria-sort', 'none');
    button.title = '点击排序：正序 → 倒序 → 取消';
    const toggle = (): void => {
      state = nextSortState(state, column.key);
      sync();
      options.onChange(state);
    };
    button.addEventListener('click', toggle);
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      toggle();
    });
    cell.append(button);
    buttons.push({ key: column.key, label, button, cell });
  });

  sync();
  return sync;
}
