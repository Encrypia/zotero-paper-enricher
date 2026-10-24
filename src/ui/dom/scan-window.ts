import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import {
  formatYear,
  renderCitationCountCell,
  renderCountryCell,
  renderImpactFactorCell,
  renderInstitutionCell,
  renderKeywordsCell,
  renderQuartileCell,
  renderTopFromMetrics,
} from '../display.js';
import type { CellView, StatusLike } from '../display.js';
import type { ScanController } from '../scan-controller.js';
import { canCancel, canFill, planForState, statusLine } from '../scan-state.js';
import { SCAN_FIELDS, itemKeyOf, type ScanField, type ScopeMode, type ScannedItem } from '../types.js';
import { describePlanForItem } from '../write-plan.js';
import type { DomDocument, DomElement, DomWindow } from './dom-types.js';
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
  return { tone: 'value', text: `${text.length} 字`, hint: text };
}

/** 全文列：显示本地 PDF 页数；没有全文显示「无」。 */
function fulltextCell(row: ScannedItem): CellView {
  if (!row.localFulltext) return { tone: 'empty', text: '无', hint: '本地没有可读全文' };
  const pages = row.localFulltextPages;
  return {
    tone: 'value',
    text: pages === null ? '有' : `${pages} 页`,
    hint: pages === null ? '本地已有可读全文（未取到页数）' : `本地 PDF 共 ${pages} 页`,
  };
}

/**
 * 一行一个单元格：默认只显示紧凑值（单行省略），行被选中时显示完整值。
 * `full` 与 `compact` 相同就不额外放节点。
 */
function expandableCell(
  doc: DomDocument,
  compact: string,
  full: string | null,
  tone: 'value' | 'empty' | 'partial' | 'failure' = 'value',
): DomElement {
  const cell = createElement(doc, 'td', { className: `cell cell-${tone}` });
  cell.append(createElement(doc, 'span', { text: compact, className: 'cell-main' }));
  const fullText = full ?? compact;
  if (fullText !== compact) cell.append(createElement(doc, 'span', { text: fullText, className: 'cell-full' }));
  cell.title = fullText;
  return cell;
}

/** 点击行切换展开；点到行内控件（复选框、按钮）时不切换。 */
function attachRowExpand(tr: DomElement): void {
  tr.setAttribute('data-expanded', 'false');
  tr.addEventListener('click', (event) => {
    const tag = (event.target as { tagName?: string } | null)?.tagName;
    if (tag && ['INPUT', 'BUTTON', 'LABEL', 'A', 'SELECT'].includes(tag)) return;
    const expanded = tr.getAttribute('data-expanded') === 'true';
    tr.setAttribute('data-expanded', expanded ? 'false' : 'true');
  });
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
      attachRowExpand(tr);
      const title = options.resolveTitle?.(row.item) ?? row.label;
      tr.append(titleCell(doc, title, row.label, [formatYear(row.year), row.journalTitle ?? '期刊未知']));
      const statistics = row.citations.value?.statistics ?? null;
      const abstractView = abstractCell(row);
      tr.append(
        expandableCell(doc, abstractView.text, abstractView.hint, abstractView.tone === 'value' ? 'value' : 'empty'),
      );
      const fulltextView = fulltextCell(row);
      tr.append(
        expandableCell(doc, fulltextView.text, fulltextView.hint, row.localFulltext ? 'value' : 'empty'),
      );
      for (const [count, kind] of [
        [statistics?.citingWorks ?? row.stored.citationCounts.citing, 'citing'],
        [statistics?.referencedWorks ?? row.stored.citationCounts.referenced, 'referenced'],
      ] as const) {
        const view = renderCitationCountCell(count, kind);
        tr.append(
          expandableCell(doc, view.text, count === null ? null : view.hint, count === null ? 'empty' : 'value'),
        );
      }

      // Top / 分区 / IF 用本次抓到的指标，没抓到时退回库里已保存的指标。
      const metricState = metricStateFor(row);
      const metrics = row.metrics.value ?? row.stored.metrics;
      const extra = [
        renderTopFromMetrics(metrics, metricState),
        renderCountryCell(row.stored.affiliation?.institutions ?? []),
        renderInstitutionCell(row.stored.affiliation?.institutions ?? []),
        renderQuartileCell(metrics, metricState),
        renderImpactFactorCell(metrics, metricState),
      ];
      for (const cell of extra) tr.append(cellFromView(doc, cell));

      // 简记与标签：紧凑值 + 完整内容（展开时显示）。
      tr.append(
        expandableCell(
          doc,
          row.stored.noteCount ? (row.stored.noteCount > 1 ? `有（${row.stored.noteCount} 版）` : '有') : '无',
          row.stored.noteFull ?? row.stored.noteSnippet,
          row.stored.noteCount ? 'value' : 'empty',
        ),
      );
      tr.append(
        expandableCell(
          doc,
          renderKeywordsCell(row.stored.keywords).text,
          row.stored.keywords.join('、') || null,
          row.stored.keywords.length ? 'value' : 'empty',
        ),
      );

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
