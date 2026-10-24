import type { CellView } from '../display.js';
import { isRenderable, truncate } from '../display.js';
import type { UiMessage } from '../messages.js';
import { XHTML_NAMESPACE, type DomDocument, type DomElement } from './dom-types.js';

/**
 * DOM 辅助：只做渲染，不含业务逻辑。
 * 键盘可达依赖原生控件（button/input/select/textarea）与 XHTML 里的
 * tabindex、aria-live；此处不拦截 Tab，也不自造焦点陷阱。
 *
 * 元素一律用 XHTML 命名空间创建：Zotero 首选项文档是 XUL 文档，
 * `createElement('label')` 会落到 XUL 命名空间，原生控件的渲染与布局都不可靠。
 */
export function createElement(
  doc: DomDocument,
  tag: string,
  options: { text?: string; className?: string; title?: string; ariaLabel?: string } = {},
): DomElement {
  const element = doc.createElementNS
    ? doc.createElementNS(XHTML_NAMESPACE, tag)
    : doc.createElement(tag);
  if (options.text !== undefined) element.textContent = options.text;
  if (options.className) element.className = options.className;
  if (options.title) element.title = options.title;
  if (options.ariaLabel) element.setAttribute('aria-label', options.ariaLabel);
  return element;
}

export function createButton(
  doc: DomDocument,
  id: string,
  label: string,
  onClick: () => void,
  title?: string,
): DomElement {
  const button = createElement(doc, 'button', { text: label, title });
  button.setAttribute('type', 'button');
  button.setAttribute('id', id);
  button.addEventListener('click', () => onClick());
  return button;
}

/** 三态单元格：未查询时不渲染任何内容，避免“空白”被误解为无数据。 */
export function cellFromView(doc: DomDocument, view: CellView, title?: string): DomElement {
  const cell = doc.createElement('td');
  if (!isRenderable(view)) {
    cell.className = 'cell cell-unqueried';
    cell.textContent = '';
    return cell;
  }
  cell.className = `cell cell-${view.tone}`;
  const main = createElement(doc, 'span', { text: view.text, className: 'cell-main' });
  cell.append(main);
  if (view.hint) {
    cell.append(createElement(doc, 'small', { text: view.hint, className: 'cell-hint' }));
  }
  if (title) {
    cell.title = title;
  }
  cell.setAttribute('aria-label', view.hint ? `${view.text}（${view.hint}）` : view.text);
  return cell;
}

export function titleCell(doc: DomDocument, label: string, fullTitle: string | null, extra: string[]): DomElement {
  const cell = doc.createElement('td');
  cell.className = 'cell cell-title';
  const title = createElement(doc, 'span', { text: truncate(label, 90), className: 'title-text' });
  if (fullTitle) title.title = fullTitle;
  cell.append(title);
  if (extra.length) {
    cell.append(createElement(doc, 'small', { text: extra.join(' · '), className: 'cell-hint' }));
  }
  return cell;
}

export function renderMessages(doc: DomDocument, container: DomElement, messages: readonly UiMessage[]): void {
  container.replaceChildren();
  for (const message of messages.slice(-6)) {
    container.append(createElement(doc, 'p', { text: message.text, className: `message message-${message.tone}` }));
  }
}

export function setStatusLine(element: DomElement, text: string): void {
  element.textContent = text;
}

export function setBusy(elements: readonly DomElement[], busy: boolean): void {
  for (const element of elements) element.disabled = busy;
}

/** 进度条用普通文本 + aria-valuenow，避免额外控件。 */
export function setProgress(element: DomElement, completed: number, total: number, label: string | null): void {
  const ratio = total > 0 ? Math.min(1, completed / total) : 0;
  element.textContent = `${completed}/${total}${label ? `（${label}）` : ''}`;
  element.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
}

export function emptyRow(doc: DomDocument, columns: number, text: string): DomElement {
  const row = doc.createElement('tr');
  const cell = doc.createElement('td');
  cell.className = 'cell cell-empty';
  cell.setAttribute('colspan', String(columns));
  cell.textContent = text;
  row.append(cell);
  return row;
}
