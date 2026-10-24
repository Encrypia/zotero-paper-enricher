import type { ItemRef } from '../../contracts/identity.js';
import type { PaperMaterial } from '../../contracts/material.js';
import { renderCoverage, truncate } from '../display.js';
import type { AiController } from '../ai-controller.js';
import { itemKeyOf } from '../types.js';
import type { DomDocument } from './dom-types.js';
import { currentDocument, requireElement } from './dom-types.js';
import { createElement, renderMessages, setProgress, setStatusLine } from './shared.js';

/**
 * AI 窗口 DOM 绑定（人工验收）。
 * 顶部状态行显示发送闸门状态：未预览 / 已预览未确认 / 已确认。
 */
export interface AiWindowItemInput {
  item: ItemRef;
  label?: string;
  material: PaperMaterial | null;
  notes?: string[];
  hasNote?: boolean;
  noteSnippet?: string | null;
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
  return `已选 ${selected} 篇 · ${usage}（上限 ${limit}） · ${gate} · 新词容器 ${state.newTerms.terms.length}/${state.newTerms.capacity}`;
}

export function mountAiWindow(options: AiWindowOptions): () => void {
  const doc = options.doc ?? currentDocument();
  if (!doc) return () => undefined;
  const controller = options.controller;
  controller.setItems(options.items);

  const status = requireElement(doc, 'config-status');
  const list = requireElement(doc, 'items');
  const newTerms = requireElement(doc, 'new-terms');
  const messages = requireElement(doc, 'messages');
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
    renderMessages(doc, messages, state.messages);
    capacityInput.value = String(state.newTerms.capacity);
    previewButton.disabled = state.phase === 'running';
    confirmButton.disabled = !state.preview || Boolean(state.confirmedAt) || state.phase === 'running';
    runButton.disabled = !state.preview || !state.confirmedAt || state.phase === 'running';
    cancelButton.disabled = state.phase !== 'running';

    list.replaceChildren();
    for (const entry of state.items) {
      const tr = doc.createElement('tr');
      const checkCell = doc.createElement('td');
      const checkbox = createElement(doc, 'input');
      checkbox.setAttribute('type', 'checkbox');
      checkbox.checked = entry.selected;
      checkbox.setAttribute('aria-label', `选择 ${entry.label}`);
      checkbox.disabled = state.phase === 'running';
      checkbox.addEventListener('change', () => controller.toggleItem(itemKeyOf(entry.item)));
      checkCell.append(checkbox);
      tr.append(checkCell);

      const titleCellElement = doc.createElement('td');
      titleCellElement.className = 'cell cell-title';
      const title = options.resolveTitle?.(entry.item) ?? entry.label;
      const titleText = createElement(doc, 'span', { text: truncate(title, 90), className: 'title-text' });
      if (entry.notes.length) titleText.title = entry.notes.join('；');
      titleCellElement.append(titleText);
      tr.append(titleCellElement);

      const coverageCell = doc.createElement('td');
      coverageCell.textContent = renderCoverage(entry.coverage);
      tr.append(coverageCell);

      const noteCell = doc.createElement('td');
      noteCell.textContent = entry.hasNote ? (entry.noteSnippet?.trim() || '有') : '无';
      if (entry.hasNote && entry.noteSnippet) noteCell.title = entry.noteSnippet;
      noteCell.className = entry.hasNote ? 'cell cell-value' : 'cell cell-empty';
      tr.append(noteCell);

      const keywordCell = doc.createElement('td');
      keywordCell.textContent = entry.keywords.length ? entry.keywords.slice(0, 3).join('、') : '无';
      if (entry.keywords.length > 3) keywordCell.textContent += ` 等 ${entry.keywords.length} 个`;
      if (entry.keywords.length) keywordCell.title = entry.keywords.join('、');
      keywordCell.className = entry.keywords.length ? 'cell cell-value' : 'cell cell-empty';
      tr.append(keywordCell);

      list.append(tr);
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
      newTerms.append(createElement(doc, 'p', { text: '容器已满：本批已暂停，请先处理容器内的新词。', className: 'message message-warning' }));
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
  clearTerms.addEventListener('click', () => controller.clearNewTerms());
  capacityInput.addEventListener('change', () => {
    const value = Number.parseInt(capacityInput.value, 10);
    if (Number.isFinite(value) && value > 0) controller.setContainerCapacity(value);
  });

  const unsubscribe = controller.subscribe(() => render());
  render();
  return () => {
    unsubscribe();
    controller.dispose();
  };
}
