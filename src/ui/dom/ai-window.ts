import type { ItemRef } from '../../contracts/identity.js';
import type { PaperMaterial } from '../../contracts/material.js';
import type { AiController } from '../ai-controller.js';
import { itemKeyOf } from '../types.js';
import type { DomDocument, DomElement } from './dom-types.js';
import { currentDocument, currentWindow, requireElement } from './dom-types.js';
import { bindProgressItemLink, createElement, fitHeaderColumns, renderProgressItemLog, setProgress, setStatusLine } from './shared.js';

/**
 * AI 窗口 DOM 绑定（人工验收）。
 * 顶部状态行显示发送闸门状态：未预览 / 已预览未确认 / 已确认。
 *
 * 列表与「条目信息补全」保持一致：一行一条、默认只显示一行摘要信息，
 * 没有勾选框（默认全部按「只补空缺」执行），点行展开看完整内容。
 */
export interface AiWindowItemInput {
  pdfVerified?:boolean;
  hasFulltext?: boolean;
  fulltextPages?: number | null;
  unsupportedReason?: string | null;
  item: ItemRef;
  label?: string;
  material: PaperMaterial | null;
  notes?: string[];
  hasNote?: boolean;
  noteSnippet?: string | null;
  /** 完整简记（展开时显示）。 */
  noteFull?: string | null;
  keywords?: string[];
}

export interface AiWindowOptions {
  openTerms?: () => void;
  controller: AiController;
  items: readonly AiWindowItemInput[];
  doc?: DomDocument | null;
  resolveTitle?: (item: ItemRef) => string | null;
}

function gateText(controller: AiController): string {
  const message = [...controller.state.messages].reverse().find(message => message.tone === 'error' || message.tone === 'warning');
  return message?.text ?? '';
}

/** 紧凑表格单元：只放文本，完整内容在详情行里。 */
function textCell(doc: DomDocument, text: string, tone: 'value' | 'empty' | 'partial' | 'failure' = 'value'): DomElement {
  return createElement(doc, 'td', { className: `cell cell-${tone}`, text });
}

/** 展开后的详情行：整行宽度显示完整内容，避免挤在窄列里。 */
function detailRow(
  doc: DomDocument,
  columns: number,
  sections: ReadonlyArray<{ label: string; text: string | null }>,
): { row: DomElement; setOpen(open: boolean): void } {
  const row = doc.createElement('tr');
  row.className = 'detail-row';
  row.hidden = true;
  const cell = createElement(doc, 'td', { className: 'cell cell-detail' });
  cell.setAttribute('colspan', String(columns));
  let lines = 0;
  for (const section of sections) {
    const text = section.text?.trim();
    if (!text) continue;
    cell.append(createElement(doc, 'p', { text: `${section.label}：${text}`, className: 'detail-line' }));
    lines += 1;
  }
  if (!lines) cell.append(createElement(doc, 'p', { text: '没有更多内容。', className: 'muted' }));
  row.append(cell);
  return {
    row,
    setOpen(open: boolean) {
      row.hidden = !open;
    },
  };
}

/** 点击行展开/收起详情；点到行内控件时不切换。 */
function attachRowExpand(tr: DomElement, toggle: () => void): void {
  tr.setAttribute('data-expanded', 'false');
  tr.addEventListener('click', (event) => {
    const tag = (event.target as { tagName?: string } | null)?.tagName;
    if (tag && ['INPUT', 'BUTTON', 'LABEL', 'A', 'SELECT'].includes(tag)) return;
    const expanded = tr.getAttribute('data-expanded') === 'true';
    tr.setAttribute('data-expanded', expanded ? 'false' : 'true');
    toggle();
  });
}

export function mountAiWindow(options: AiWindowOptions): () => void {
  const doc = options.doc ?? currentDocument();
  if (!doc) return () => undefined;
  const controller = options.controller;
  controller.setItems(options.items);

  const status = requireElement(doc, 'config-status');
  const list = requireElement(doc, 'items');
  const newTerms = requireElement(doc, 'new-terms');
  const progress = requireElement(doc, 'progress');
  bindProgressItemLink(doc,'items',()=>controller.state.activeItemKey);
  const fulltextCheckbox = requireElement(doc, 'use-fulltext');
  const autoAcceptCheckbox = doc.getElementById('auto-accept-terms');
  autoAcceptCheckbox?.addEventListener('change', () => controller.setAutoAcceptTerms(autoAcceptCheckbox.checked));
  const abstractRadio = doc.getElementById('use-abstract');
  abstractRadio?.addEventListener('change', () => { if (abstractRadio.checked) controller.setUseFulltext(false); });
  fulltextCheckbox.addEventListener('change', () => controller.setUseFulltext(fulltextCheckbox.checked));
  const outputInputs = (['note', 'keywords'] as const).map(field => ({ field, input: doc.getElementById(`output-${field}`) }));
  for (const {field, input} of outputInputs) input?.addEventListener('change', () => controller.setOutput(field, input.checked));
  const runButton = requireElement(doc, 'btn-run');
  const cancelButton = requireElement(doc, 'btn-cancel');
  const capacityInput = doc.getElementById('container-capacity');
  const clearTerms = doc.getElementById('btn-clear-terms');
  doc.getElementById('btn-terms')?.addEventListener('click', () => options.openTerms?.());

  const initialValues = new Map<string, string[]>();
  const render = (): void => {
    const state = controller.state;
    const notice = gateText(controller);
    setStatusLine(status, notice);
    status.hidden = !notice;
    setProgress(progress, state.progress.completed, state.progress.total, doc.getElementById('progress-log') ? null : state.progress.currentLabel);
    /**
     * 「第 x/y 篇」必须用同一套数：分母是**本次要处理的篇数**（`progress.total`，
     * 已排除不支持、已有简记与标签的条目），分子也只能由它推进。
     * 以前拿 `state.items` 的下标当分子，而 `items` 包含全部条目（含被跳过的），
     * 于是会出现「第 393/308 篇」这种分子大于分母的读数。
     */
    if (state.phase === 'running') {
      const total = state.progress.total;
      if (total > 0) progress.textContent = `第 ${Math.min(state.progress.completed + 1, total)}/${total} 篇`;
    }
    const meter = doc.getElementById('progress-meter');
    meter?.setAttribute('max', String(Math.max(1, state.progress.total)));
    meter?.setAttribute('value', String(state.progress.completed));
    if (capacityInput) capacityInput.value = String(state.newTerms.capacity);
    const busy = state.phase === 'running' || state.phase === 'previewing';
    fulltextCheckbox.disabled = busy;
    fulltextCheckbox.checked = state.useFulltext;
    if (abstractRadio) { abstractRadio.checked = !state.useFulltext; abstractRadio.disabled = busy; }
    if (autoAcceptCheckbox) { autoAcceptCheckbox.checked = state.autoAcceptTerms; autoAcceptCheckbox.disabled = busy; }
    for (const {field, input} of outputInputs) if (input) { input.checked = state.outputs[field]; input.disabled = busy; }
    runButton.disabled = !state.items.length || busy || (!state.outputs.note && !state.outputs.keywords);
    cancelButton.disabled = !busy;

    list.replaceChildren();
    if (!state.items.length) {
      const empty = createElement(doc, 'td', { text: '没有条目。', className: 'cell cell-empty' });
      empty.setAttribute('colspan', '6');
      const tr = createElement(doc, 'tr');
      tr.append(empty);
      list.append(tr);
      return;
    }

    for (const [rowIndex, entry] of state.items.entries()) {
      const tr = doc.createElement('tr');
      tr.setAttribute('data-key', itemKeyOf(entry.item));
      if(state.phase==='running'&&state.activeItemKey===itemKeyOf(entry.item))tr.setAttribute('aria-busy','true');
      tr.setAttribute('data-row-parity', rowIndex % 2 ? 'odd' : 'even');

      const title = options.resolveTitle?.(entry.item) ?? entry.label;
      const titleCell = createElement(doc, 'td', { className: 'cell cell-title' });
      titleCell.append(createElement(doc,'span',{text:title,className:'title-text'}));
      titleCell.title = title;
      tr.append(createElement(doc, 'td', {text:String(rowIndex + 1),className:'cell cell-number'}), titleCell);
      if (entry.unsupportedReason) {
        const unsupported = textCell(doc, entry.unsupportedReason, 'partial');
        unsupported.setAttribute('colspan', '4');
        tr.append(unsupported);
        list.append(tr);
        continue;
      }

      const material = entry.material;
      const abstractChars = material?.abstractText?.trim().length ?? 0;
      const keywords = entry.keywords;
      const abstractCell = textCell(doc, abstractChars ? `${abstractChars}` : '无', abstractChars ? 'value' : 'empty');
      abstractCell.title = `${abstractChars} 字`;
      tr.append(abstractCell);
      tr.append(
        textCell(
          doc,
          entry.hasFulltext ? (entry.fulltextPages ? `${entry.fulltextPages}页` : '有')+(entry.pdfVerified?'':'*') : '无',
          entry.hasFulltext ? 'value' : 'empty',
        ),
      );
      const itemResult = state.results.find(result => itemKeyOf(result.item) === itemKeyOf(entry.item));
      const noteFailed = itemResult?.noteStatus === 'failed' || itemResult?.writeStatus === 'failed';
      const noteCell = textCell(
          doc,
          state.activeItemKey === itemKeyOf(entry.item) ? '总结中…' : entry.hasNote ? entry.noteSnippet?.trim() || '有' : noteFailed ? '总结失败' : '无',
          noteFailed ? 'failure' : entry.hasNote ? 'value' : 'empty',
        );
      if (itemResult?.messages.length) noteCell.title = itemResult.messages.join('\n');
      tr.append(noteCell);
      tr.append(
        textCell(doc, itemResult?.keywordStatus === 'failed' ? '失败' : String(keywords.length), keywords.length ? 'value' : itemResult?.keywordStatus === 'failed' ? 'failure' : 'empty'),
      );

      // 详情行：只把标题、简记、标签展开成完整内容；摘要/全文等保持原样（摘要始终显示字数）。
      const detail = detailRow(doc, 6, [
        { label: '完整标题', text: title },
        { label: '简记', text: entry.noteFull ?? entry.noteSnippet ?? null },
        { label: 'AI 标签', text: keywords.length ? keywords.join('、') : null },
      ]);
      detail.row.setAttribute('data-row-parity', rowIndex % 2 ? 'odd' : 'even');
      attachRowExpand(tr, () => detail.setOpen(tr.getAttribute('data-expanded') === 'true'));

      const key = itemKeyOf(entry.item);
      const values = [entry.noteFull ?? entry.noteSnippet ?? '', keywords.join('、')];
      const before = initialValues.get(key);
      if (!before) initialValues.set(key, values);
      else [tr.children[4],tr.children[5]].forEach((cell,i) => {
        if (cell && values[i] && values[i] !== before[i]) cell.setAttribute('data-change', before[i] ? 'updated' : 'added');
      });
      list.append(tr, detail.row);
    }
    const entry=state.items.find(entry=>itemKeyOf(entry.item)===state.activeItemKey);
    renderProgressItemLog(doc,'items',state.activeItemKey,entry?`${options.resolveTitle?.(entry.item)??entry.label}—${state.outputs.note&&state.outputs.keywords?'简记 / AI 标签':state.outputs.note?'简记':'AI 标签'}\n${state.progress.currentLabel??''}`:null);

    newTerms.replaceChildren();
    newTerms.append(createElement(doc, 'span', { text: `待处理新词 ${state.newTerms.terms.length} 个；在子窗口编辑、加入词表或确认合并。`, className: 'muted' }));
    if (state.newTerms.full) {
      newTerms.append(
        createElement(doc, 'p', { text: '容器已满：本批已暂停，请先处理容器内的新词。', className: 'message message-warning' }),
      );
    }
  };

  runButton.addEventListener('click', () => {
    void controller.startSummary(fulltextCheckbox.checked);
  });
  cancelButton.addEventListener('click', () => controller.cancel());
  capacityInput?.addEventListener('change', () =>
    controller.setContainerCapacity(Number.parseInt(capacityInput!.value, 10)),
  );
  clearTerms?.addEventListener('click', () => controller.clearNewTerms());

  const fitHeaders = () => fitHeaderColumns(doc, 'items');
  fitHeaders();
  currentWindow()?.addEventListener('load', fitHeaders);
  currentWindow()?.addEventListener('resize', fitHeaders);
  const unsubscribe = controller.subscribe(() => render());
  render();
  return () => {
    unsubscribe();
    controller.dispose();
  };
}
