import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import {
  formatYear,
  renderAbstractCell,
  renderCitationsCell,
  renderFulltextCell,
  renderMetricsCell,
} from '../display.js';
import type { ScanController } from '../scan-controller.js';
import { canCancel, canRetry, canRun, canScan, planForState, statusLine } from '../scan-state.js';
import { SCAN_FIELDS, itemKeyOf, type ScanField, type ScopeMode } from '../types.js';
import { describePlanForItem } from '../write-plan.js';
import type { DomDocument, DomWindow } from './dom-types.js';
import { currentDocument, currentWindow, requireElement } from './dom-types.js';
import {
  cellFromView,
  createElement,
  emptyRow,
  renderMessages,
  setProgress,
  setStatusLine,
  titleCell,
} from './shared.js';

/**
 * 补全窗口的 DOM 绑定（人工验收，不在自动化测试中执行）。
 *
 * XHTML 元素 id 见 content/scan.xhtml；所有控件都是原生控件，Tab 顺序即
 * 视觉顺序，状态区带 aria-live。
 */
export interface ScanWindowArguments {
  items?: ItemRef[];
  collection?: CollectionRef | null;
  mode?: ScopeMode;
}

export interface ScanWindowOptions {
  controller: ScanController;
  doc?: DomDocument | null;
  win?: DomWindow | null;
  metricTemplate?: string | null;
  resolveTitle?: (item: ItemRef) => string | null;
}

export function readScanArguments(win: DomWindow | null): ScanWindowArguments {
  const args = win?.arguments?.[0] as ScanWindowArguments | undefined;
  return args ?? {};
}

export function mountScanWindow(options: ScanWindowOptions): () => void {
  const doc = options.doc ?? currentDocument();
  if (!doc) return () => undefined;
  const win = options.win ?? currentWindow();
  const controller = options.controller;
  const args = readScanArguments(win);
  if (args.items?.length) {
    controller.setScope({
      mode: args.mode ?? (args.collection ? 'collection' : 'selected_items'),
      items: args.items,
      collection: args.collection ?? null,
    });
  }

  const scopeSelect = requireElement(doc, 'scope');
  const status = requireElement(doc, 'config-status');
  const progress = requireElement(doc, 'progress');
  const messages = requireElement(doc, 'messages');
  const rows = requireElement(doc, 'rows');
  const scanButton = requireElement(doc, 'btn-scan');
  const runButton = requireElement(doc, 'btn-run');
  const cancelButton = requireElement(doc, 'btn-cancel');
  const retryButton = requireElement(doc, 'btn-retry');
  const resetButton = requireElement(doc, 'btn-reset-options');
  const fieldInputs = SCAN_FIELDS.map((field) => ({
    field,
    input: requireElement(doc, `field-${field}`),
  }));

  const render = (): void => {
    const state = controller.state;
    scopeSelect.value = state.scope.mode;
    for (const { field, input } of fieldInputs) input.checked = state.fields[field];
    scanButton.disabled = !canScan(state);
    runButton.disabled = !canRun(state);
    cancelButton.disabled = !canCancel(state);
    retryButton.disabled = !canRetry(state);
    setStatusLine(status, statusLine(state));
    setProgress(progress, state.progress.completed, state.progress.total, state.progress.currentLabel);
    renderMessages(doc, messages, state.messages);

    const plan = planForState(state);
    rows.replaceChildren();
    if (!state.rows.length) {
      const columns = SCAN_FIELDS.length + 3;
      rows.append(emptyRow(doc, columns, state.phase === 'idle' ? '尚未扫描。选择范围后点击“扫描缺口”。' : '没有可显示的条目。'));
      return;
    }
    for (const row of state.rows) {
      const tr = doc.createElement('tr');
      tr.setAttribute('data-key', itemKeyOf(row.item));
      const title = options.resolveTitle?.(row.item) ?? row.label;
      tr.append(titleCell(doc, title, row.label, [formatYear(row.year), row.journalTitle ?? '期刊未知']));
      const cells = [
        renderAbstractCell(row.abstract, row.existingAbstract),
        renderFulltextCell(row.fulltext),
        renderCitationsCell(row.citations),
        renderMetricsCell(row.metrics.value, row.metrics, { template: options.metricTemplate ?? null }),
      ];
      for (const cell of cells) tr.append(cellFromView(doc, cell));
      const planCell = doc.createElement('td');
      planCell.className = 'cell cell-plan';
      planCell.textContent = describePlanForItem(plan, itemKeyOf(row.item));
      tr.append(planCell);

      const reviewCell = doc.createElement('td');
      reviewCell.className = 'cell cell-review';
      if (plan.reviewKeys.includes(itemKeyOf(row.item))) {
        const label = createElement(doc, 'label', { text: '确认写入需复核的摘要' });
        const checkbox = createElement(doc, 'input');
        checkbox.setAttribute('type', 'checkbox');
        checkbox.setAttribute('aria-label', `确认 ${title} 的摘要写入`);
        checkbox.addEventListener('change', () => controller.confirmReview(itemKeyOf(row.item)));
        label.append(checkbox);
        reviewCell.append(label);
      }
      tr.append(reviewCell);
      rows.append(tr);
    }
  };

  scopeSelect.addEventListener('change', () => {
    const mode = scopeSelect.value as ScopeMode;
    const state = controller.state;
    controller.setScope({ mode, items: state.scope.items, collection: state.scope.collection });
  });
  for (const { field, input } of fieldInputs) {
    input.addEventListener('change', () => controller.toggleField(field as ScanField, input.checked));
  }
  scanButton.addEventListener('click', () => {
    void controller.scan();
  });
  runButton.addEventListener('click', () => {
    void controller.run();
  });
  cancelButton.addEventListener('click', () => controller.cancel());
  retryButton.addEventListener('click', () => {
    void controller.retry();
  });
  resetButton.addEventListener('click', () => controller.resetOptions());

  const unsubscribe = controller.subscribe(() => render());
  render();
  return () => {
    unsubscribe();
    controller.dispose();
  };
}
