import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import {
  formatYear,
  renderCitationsCell,
  renderCountryCell,
  renderImpactFactorCell,
  renderInstitutionCell,
  renderKeywordsCell,
  renderMetricsCell,
  renderNoteCell,
  renderQuartileCell,
  renderTopFromMetrics,
} from '../display.js';
import type { CellView, StatusLike } from '../display.js';
import type { ScanController } from '../scan-controller.js';
import { canCancel, canFill, planForState, statusLine } from '../scan-state.js';
import { SCAN_FIELDS, itemKeyOf, type ScanField, type ScopeMode, type ScannedItem } from '../types.js';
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
  /** 收藏夹显示名；缺省时范围文案退回 collectionKey。 */
  collectionName?: string | null;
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

/** 本次没抓到指标时用已保存的指标，状态按"有数据即可展示"处理。 */
function metricStateFor(row: ScannedItem): StatusLike {
  if (row.metrics.status !== 'not_requested') return row.metrics;
  if (row.stored.metrics.length) return { status: 'success', error: null, note: '来自已保存的指标记录' };
  return row.metrics;
}

/** 摘要列：只显示字数或「无」。 */
function abstractCell(row: ScannedItem): CellView {
  const text = row.existingAbstract?.trim() ?? '';
  if (!text) return { tone: 'empty', text: '无', hint: '库里没有摘要' };
  return { tone: 'value', text: `${text.length} 字`, hint: text.slice(0, 120) };
}

/** 全文列：只显示有无。 */
function fulltextCell(row: ScannedItem): CellView {
  return row.localFulltext
    ? { tone: 'value', text: '有', hint: '本地已有可读全文' }
    : { tone: 'empty', text: '无', hint: '本地没有可读全文' };
}

export function mountScanWindow(options: ScanWindowOptions): () => void {
  const doc = options.doc ?? currentDocument();
  if (!doc) return () => undefined;
  const win = options.win ?? currentWindow();
  const controller = options.controller;
  const args = readScanArguments(win);
  if (args.items?.length || args.collection) {
    controller.setScope({
      mode: args.mode ?? (args.collection ? 'collection' : 'selected_items'),
      items: args.items ?? [],
      collection: args.collection ?? null,
      collectionLabel: args.collectionName ?? null,
    });
  }

  const scopeSelect = requireElement(doc, 'scope');
  const status = requireElement(doc, 'config-status');
  const progress = requireElement(doc, 'progress');
  const messages = requireElement(doc, 'messages');
  const rows = requireElement(doc, 'rows');
  const fillButton = requireElement(doc, 'btn-fill');
  const cancelButton = requireElement(doc, 'btn-cancel');
  const resetButton = requireElement(doc, 'btn-reset-options');
  const fieldInputs = SCAN_FIELDS.map((field) => ({
    field,
    input: requireElement(doc, `field-${field}`),
  }));

  const render = (): void => {
    const state = controller.state;
    scopeSelect.value = state.scope.mode;
    for (const { field, input } of fieldInputs) input.checked = state.fields[field];
    fillButton.disabled = !canFill(state);
    cancelButton.disabled = !canCancel(state);
    setStatusLine(status, statusLine(state));
    setProgress(progress, state.progress.completed, state.progress.total, state.progress.currentLabel);
    renderMessages(doc, messages, state.messages);

    const plan = planForState(state);
    rows.replaceChildren();
    if (!state.rows.length) {
      const columns = SCAN_FIELDS.length + 10;
      rows.append(emptyRow(doc, columns, state.phase === 'idle' ? '正在读取本地状态…' : '没有可显示的条目。'));
      return;
    }
    for (const row of state.rows) {
      const tr = doc.createElement('tr');
      tr.setAttribute('data-key', itemKeyOf(row.item));
      const title = options.resolveTitle?.(row.item) ?? row.label;
      tr.append(titleCell(doc, title, row.label, [formatYear(row.year), row.journalTitle ?? '期刊未知']));
      const cells = [
        abstractCell(row),
        fulltextCell(row),
        renderCitationsCell(row.citations),
        renderMetricsCell(row.stored.metrics, metricStateFor(row), { template: options.metricTemplate ?? null }),
      ];
      for (const cell of cells) tr.append(cellFromView(doc, cell));

      // Top / 分区 / IF 用本次抓到的指标，没抓到时退回库里已保存的指标。
      const metricState = metricStateFor(row);
      const metrics = row.metrics.value ?? row.stored.metrics;
      const extra = [
        renderTopFromMetrics(metrics, metricState),
        renderCountryCell(row.stored.affiliation?.institutions ?? []),
        renderInstitutionCell(row.stored.affiliation?.institutions ?? []),
        renderQuartileCell(metrics, metricState),
        renderImpactFactorCell(metrics, metricState),
        renderNoteCell(row.stored.noteCount, row.stored.noteSnippet),
        renderKeywordsCell(row.stored.keywords),
      ];
      for (const cell of extra) tr.append(cellFromView(doc, cell));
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
    controller.setScope({
      mode,
      items: state.scope.items,
      collection: state.scope.collection,
      collectionLabel: state.scope.collectionLabel ?? null,
    });
  });
  for (const { field, input } of fieldInputs) {
    input.addEventListener('change', () => controller.toggleField(field as ScanField, input.checked));
  }
  fillButton.addEventListener('click', () => {
    void controller.fillGaps();
  });
  cancelButton.addEventListener('click', () => controller.cancel());
  resetButton.addEventListener('click', () => controller.resetOptions());

  const unsubscribe = controller.subscribe(() => render());
  // 打开即显示本地状态，不需要先点按钮。
  render();
  void controller.refreshLocal();
  return () => {
    unsubscribe();
    controller.dispose();
  };
}
