import type { CellView } from '../display.js';
import { isRenderable } from '../display.js';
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

/**
 * 三态单元格：未查询时不渲染任何内容，避免"空白"被误解为无数据。
 *
 * 单元格只显示数值本身；说明文字（`CellView.hint`）放进 `title`/`aria-label`，
 * 不在行内另起一行小字，避免列表被提示文字淹没。
 */
export function cellFromView(doc: DomDocument, view: CellView, title?: string): DomElement {
  const cell = doc.createElement('td');
  if (!isRenderable(view)) {
    cell.className = 'cell cell-unqueried';
    cell.textContent = '';
    return cell;
  }
  cell.className = `cell cell-${view.tone}`;
  cell.append(createElement(doc, 'span', { text: view.text, className: 'cell-main' }));
  const tooltip = [title, view.hint].filter(Boolean).join('\n');
  if (tooltip) {
    cell.title = tooltip;
  }
  cell.setAttribute('aria-label', view.hint ? `${view.text}（${view.hint}）` : view.text);
  return cell;
}

export function titleCell(doc: DomDocument, label: string, fullTitle: string | null, extra: string[]): DomElement {
  const cell = doc.createElement('td');
  cell.className = 'cell cell-title';
  const title = createElement(doc, 'span', { text: label, className: 'title-text' });
  const tooltip = [fullTitle, ...extra].filter(Boolean).join('\n');
  if (tooltip) title.title = tooltip;
  cell.append(title);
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

/** Size data columns from their header labels; the title gets the remaining space. */
export function fitHeaderColumns(doc: DomDocument, bodyId: string): void {
  type Measurable = DomElement & { closest?(selector: string): Measurable | null; getBoundingClientRect?(): { width: number } };
  const table = (doc.getElementById(bodyId) as Measurable | null)?.closest?.('table');
  if (!table) return;
  const headers = [...table.querySelectorAll('thead th')];
  for (const header of headers.slice(1)) {
    const label = header.querySelector('label, .column-heading') as Measurable | null;
    const width = label?.getBoundingClientRect?.().width;
    if (width && Number.isFinite(width)) header.style.width = `${Math.max(Math.ceil(width) + 4, Number(header.getAttribute('data-min-width')) || 0)}px`;
  }
}

/** Jump to the active row without toggling details or taking focus from an editor. */
export function bindProgressItemLink(doc:DomDocument,bodyId:string,activeKey:()=>string|null):void {
 const link=doc.getElementById('progress-log');
 link?.addEventListener('click',event=>{event.preventDefault();const key=activeKey();if(!key)return;const body=doc.getElementById(bodyId);const row=body&&[...body.children].find(row=>row.getAttribute('data-key')===key);row?.scrollIntoView?.({block:'center',behavior:'smooth'});});
}

/** Keep the title's truncation width identical to the list; never truncate the field. */
/**
 * 进度行：`题目—字段（已导入/总数）`。
 *
 * `label` 允许两行：第一行显示，第二行（子模块的细节，例如「已保存 112/1124」）进 tooltip。
 * `suffix` 是给用户直接看的计数后缀（如 `（112/1124）`），挂在字段后面 —— 只在第一行显示
 * 「题目—文献」会让人以为没有进度。
 */
export function renderProgressItemLog(doc:DomDocument,bodyId:string,key:string|null,label:string|null,suffix = ''):void {
 const link=doc.getElementById('progress-log');if(!link)return;
 const visible=label?.split('\n')[0]??'',separator=visible.lastIndexOf('—');
 let title=link.querySelector('.progress-log-title'),field=link.querySelector('.progress-log-field');
 if(!title||!field){title=createElement(doc,'span',{className:'progress-log-title'});field=createElement(doc,'span',{className:'progress-log-field'});link.replaceChildren(title,field);}
 const body=doc.getElementById(bodyId),row=body&&[...body.children].find(row=>row.getAttribute('data-key')===key);
 const node=row?.querySelector('.title-text') as (DomElement&{getBoundingClientRect?():{width:number}})|null;
 title.textContent=node?.textContent??(separator<0?visible:visible.slice(0,separator));field.textContent=(separator<0?'':visible.slice(separator))+suffix;
 const width=node?.getBoundingClientRect?.().width;if(width&&Number.isFinite(width))title.style.width=`${width}px`;
 link.title=label??'';link.hidden=!key||!label;
}
