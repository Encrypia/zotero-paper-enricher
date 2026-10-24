import type { ItemRef } from '../../contracts/identity.js';
import type { PaperMaterial } from '../../contracts/material.js';
import { truncate } from '../display.js';
import type { AiController } from '../ai-controller.js';
import { itemKeyOf } from '../types.js';
import type { DomDocument, DomElement } from './dom-types.js';
import { currentDocument, requireElement } from './dom-types.js';
import { createElement, setProgress, setStatusLine } from './shared.js';

/**
 * AI 窗口 DOM 绑定（人工验收）。
 * 顶部状态行显示发送闸门状态：未预览 / 已预览未确认 / 已确认。
 *
 * 列表与「条目信息补全」保持一致：一行一条、默认只显示一行摘要信息，
 * 没有勾选框（默认全部按「只补空缺」执行），点行展开看完整内容。
 */
export interface AiWindowItemInput {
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
  controller: AiController;
  items: readonly AiWindowItemInput[];
  doc?: DomDocument | null;
  resolveTitle?: (item: ItemRef) => string | null;
}

function gateText(controller: AiController): string {
  const state = controller.state;
  const selected = state.items.filter((item) => item.selected).length;
  const usage = state.preview
    ? `材料 ${state.preview.totalCharacters} 字符`
    : `材料 ${state.usage.inputCharacters} 字符`;
  const limit = state.usage.limit === null ? '不限' : String(state.usage.limit);
  const gate = !state.preview ? '未生成材料预览' : state.confirmedAt ? '已确认发送' : '已预览，等待确认';
  // 窗口不再显示消息列表：失败原因直接接在状态行末尾，否则用户看不到。
  const lastError = [...state.messages].reverse().find((message) => message.tone === 'error');
  const suffix = lastError ? ` · ${lastError.text}` : '';
  return `将处理 ${selected} 篇 · ${usage}（上限 ${limit}） · ${gate} · 新词容器 ${state.newTerms.terms.length}/${state.newTerms.capacity}${suffix}`;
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
  const previewButton = requireElement(doc, 'btn-preview');
  const confirmButton = requireElement(doc, 'btn-confirm');
  const runButton = requireElement(doc, 'btn-run');
  const cancelButton = requireElement(doc, 'btn-cancel');
  const capacityInput = requireElement(doc, 'container-capacity');
  const clearTerms = requireElement(doc, 'btn-clear-terms');

  const render = (): void => {
    const state = controller.state;
    setStatusLine(status, gateText(controller));
    setProgress(progress, state.progress.completed, state.progress.total, state.progress.currentLabel);
    capacityInput.value = String(state.newTerms.capacity);
    previewButton.disabled = state.phase === 'running';
    confirmButton.disabled = !state.preview || Boolean(state.confirmedAt) || state.phase === 'running';
    runButton.disabled = !state.preview || !state.confirmedAt || state.phase === 'running';
    cancelButton.disabled = state.phase !== 'running';

    list.replaceChildren();
    if (!state.items.length) {
      const empty = createElement(doc, 'td', { text: '没有条目。', className: 'cell cell-empty' });
      empty.setAttribute('colspan', '5');
      const tr = createElement(doc, 'tr');
      tr.append(empty);
      list.append(tr);
      return;
    }

    for (const entry of state.items) {
      const tr = doc.createElement('tr');
      tr.setAttribute('data-key', itemKeyOf(entry.item));

      const title = options.resolveTitle?.(entry.item) ?? entry.label;
      const titleCell = createElement(doc, 'td', { className: 'cell cell-title', text: truncate(title, 90) });
      titleCell.title = title;
      tr.append(titleCell);

      const material = entry.material;
      const abstractChars = material?.abstractText?.trim().length ?? 0;
      const pages = material?.pageCount ?? null;
      const keywords = entry.keywords;
      tr.append(textCell(doc, abstractChars ? `${abstractChars} 字` : '无', abstractChars ? 'value' : 'empty'));
      tr.append(
        textCell(
          doc,
          !material?.hasFulltext ? '无' : pages === null ? '有' : `${pages} 页`,
          material?.hasFulltext ? 'value' : 'empty',
        ),
      );
      tr.append(
        textCell(
          doc,
          entry.hasNote ? entry.noteSnippet?.trim() || '有' : '无',
          entry.hasNote ? 'value' : 'empty',
        ),
      );
      tr.append(
        textCell(doc, keywords.length ? keywords.slice(0, 4).join('、') : '无', keywords.length ? 'value' : 'empty'),
      );

      // 详情行：整行宽度显示完整标题、摘要全文、简记全文与全部标签。
      const detail = detailRow(doc, 5, [
        { label: '完整标题', text: title },
        { label: '说明', text: entry.notes.length ? entry.notes.join('；') : null },
        { label: '原文摘要', text: material?.abstractText ?? null },
        {
          label: '全文',
          text: material?.hasFulltext
            ? pages === null
              ? '本地已有可读全文（未取到页数）'
              : `本地 PDF 共 ${pages} 页`
            : null,
        },
        { label: 'AI 简记', text: entry.noteFull ?? entry.noteSnippet ?? null },
        { label: '标签', text: keywords.length ? keywords.join('、') : null },
      ]);
      attachRowExpand(tr, () => detail.setOpen(tr.getAttribute('data-expanded') !== 'true'));

      list.append(tr, detail.row);
    }

    newTerms.replaceChildren();
    if (!state.newTerms.terms.length) {
      newTerms.append(createElement(doc, 'p', { text: '暂无新词。', className: 'muted' }));
    }
    for (const term of state.newTerms.terms) {
      const chip = createElement(doc, 'span', { text: term, className: 'chip' });
      const remove = createElement(doc, 'button', { text: '×', className: 'chip-remove' });
      remove.setAttribute('type', 'button');
      remove.setAttribute('aria-label', `移除新词 ${term}`);
      remove.addEventListener('click', () => controller.removeNewTerm(term));
      chip.append(remove);
      newTerms.append(chip);
    }
    if (state.newTerms.full) {
      newTerms.append(
        createElement(doc, 'p', { text: '容器已满：本批已暂停，请先处理容器内的新词。', className: 'message message-warning' }),
      );
    }
  };

  previewButton.addEventListener('click', () => {
    void controller.previewMaterials();
  });
  confirmButton.addEventListener('click', () => controller.confirmSend());
  runButton.addEventListener('click', () => {
    void controller.run();
  });
  cancelButton.addEventListener('click', () => controller.cancel());
  capacityInput.addEventListener('change', () =>
    controller.setContainerCapacity(Number.parseInt(capacityInput.value, 10)),
  );
  clearTerms.addEventListener('click', () => controller.clearNewTerms());

  const unsubscribe = controller.subscribe(() => render());
  render();
  return () => {
    unsubscribe();
    controller.dispose();
  };
}
