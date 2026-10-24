import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import {
  formatYear,
  renderCitationCountCell,
  renderCountryCell,
  renderImpactFactorCell,
  renderInstitutionCell,
  renderQuartileCell,
  renderTopFromMetrics,
} from '../display.js';
import type { CellView, StatusLike } from '../display.js';
import type { ScanController } from '../scan-controller.js';
import { canCancel, canFill, statusLine } from '../scan-state.js';
import { SCAN_FIELDS, itemKeyOf, type ScanField, type ScopeMode, type ScannedItem } from '../types.js';
import type { DomDocument, DomElement, DomWindow } from './dom-types.js';
import { currentDocument, currentWindow, requireElement } from './dom-types.js';
import {
  cellFromView,
  createElement,
  emptyRow,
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

/** 点击行展开/收起详情；点到行内控件（复选框、按钮）时不切换。 */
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

    rows.replaceChildren();
    if (!state.rows.length) {
      // 列数固定为 10（文献 + 9 个字段列），与表头保持一致。
      rows.append(emptyRow(doc, 10, state.phase === 'idle' ? '正在读取本地状态…' : '没有可显示的条目。'));
      return;
    }
    for (const row of state.rows) {
      const tr = doc.createElement('tr');
      tr.setAttribute('data-key', itemKeyOf(row.item));
      const title = options.resolveTitle?.(row.item) ?? row.label;
      tr.append(titleCell(doc, title, row.label, [formatYear(row.year), row.journalTitle ?? '期刊未知']));

      const statistics = row.citations.value?.statistics ?? null;
      const citing = statistics?.citingWorks ?? row.stored.citationCounts.citing;
      const referenced = statistics?.referencedWorks ?? row.stored.citationCounts.referenced;
      const abstractView = abstractCell(row);
      const fulltextView = fulltextCell(row);

      // Top / 分区 / IF 用本次抓到的指标，没抓到时退回库里已保存的指标。
      const metricState = metricStateFor(row);
      const metrics = row.metrics.value ?? row.stored.metrics;
      const topView = renderTopFromMetrics(metrics, metricState);
      const countryView = renderCountryCell(row.stored.affiliation?.institutions ?? []);
      const institutionView = renderInstitutionCell(row.stored.affiliation?.institutions ?? []);
      const quartileView = renderQuartileCell(metrics, metricState);
      const ifView = renderImpactFactorCell(metrics, metricState);
      const citingView = renderCitationCountCell(citing, 'citing');
      const referencedView = renderCitationCountCell(referenced, 'referenced');

      for (const view of [
        abstractView,
        fulltextView,
        citingView,
        referencedView,
        topView,
        countryView,
        institutionView,
        quartileView,
        ifView,
      ]) {
        tr.append(cellFromView(doc, view));
      }

      // 详情行：整行宽度显示完整内容（摘要全文等不再被窄列挤住）。
      const detail = detailRow(doc, 10, [
        { label: '完整标题', text: title },
        { label: '原文摘要', text: row.existingAbstract },
        { label: '全文', text: fulltextView.hint },
        { label: '被引', text: citing === null ? null : citingView.hint },
        { label: '参考文献', text: referenced === null ? null : referencedView.hint },
        { label: 'Top', text: topView.hint },
        { label: '国家', text: countryView.hint },
        { label: '机构', text: institutionView.hint },
        { label: '期刊分区', text: quartileView.hint },
        { label: 'IF', text: ifView.hint },
      ]);
      attachRowExpand(tr, () => detail.setOpen(tr.getAttribute('data-expanded') !== 'true'));

      rows.append(tr, detail.row);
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
