import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import { missingJournalSystems } from '../../contracts/journal-cache.js';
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
import { SCAN_COLUMNS, columnEnabled, itemKeyOf, type ScanField, type ScopeMode, type ScannedItem } from '../types.js';
import type { DomDocument, DomElement, DomWindow } from './dom-types.js';
import { currentDocument, currentWindow, requireElement } from './dom-types.js';
import {
  fitHeaderColumns,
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
  readMetricTemplate?: () => Promise<string | null>;
  resolveTitle?: (item: ItemRef) => string | null;
  /** 在系统浏览器里打开链接（窗口脚本用 Zotero.launchURL 提供）；返回 false 表示打不开。 */
  openExternal?: ((url: string) => boolean) | null;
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

/** 摘要为空时，单元格右侧挂一个「粘贴」按钮，点开就是手动粘贴入口。 */
function missingAbstractCell(doc: DomDocument, onOpen: () => void): DomElement {
  const cell = doc.createElement('td');
  cell.className = 'cell cell-empty';
  cell.append(createElement(doc, 'span', { text: '无', className: 'cell-main' }));
  const button = createElement(doc, 'button', { text: '粘贴', className: 'mini' });
  button.setAttribute('type', 'button');
  button.title = '打开 DOI 页面复制摘要，粘贴到这里的输入框';
  // 补全过程中列表会随进度重画，按钮可能在鼠标按下和抬起之间被替换掉，
  // 那样 click 事件就落不到按钮上。按下即打开，避免「点了没反应」。
  button.addEventListener('mousedown', () => onOpen());
  button.addEventListener('click', () => onOpen());
  cell.append(button);
  return cell;
}

/** 条目的 DOI 页面；没有 DOI 时为 null。 */
function doiUrlOf(row: ScannedItem): string | null {
  const doi = row.identity.value?.doi?.trim();
  return doi ? `https://doi.org/${doi}` : null;
}

interface ManualSection {
  element: DomElement;
  textarea: DomElement;
  setMessage(text: string): void;
}

/**
 * 手动粘贴摘要：打开 DOI 页面复制，再粘到这里保存。
 *
 * 只在条目还没有摘要时出现，避免覆盖库里已有的内容。
 */
function manualAbstractSection(options: {
  doc: DomDocument;
  doiUrl: string | null;
  draft: string;
  message: string | null;
  onDraft: (text: string) => void;
  onOpen: () => void;
  onSave: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
}): ManualSection {
  const doc = options.doc;
  const box = createElement(doc, 'div', { className: 'manual-box' });
  box.append(
    createElement(doc, 'p', {
      text: '这条还没有摘要：点「打开 DOI 页面」在浏览器里复制摘要，粘贴到下面后保存。',
      className: 'manual-hint',
    }),
  );

  const openRow = createElement(doc, 'div', { className: 'manual-actions' });
  const open = createElement(doc, 'button', { text: '打开 DOI 页面' });
  open.setAttribute('type', 'button');
  if (options.doiUrl) {
    open.addEventListener('click', () => options.onOpen());
  } else {
    open.disabled = true;
    open.title = '该条目没有 DOI，无法自动打开；请手动到出版社页面复制';
  }
  openRow.append(open);
  box.append(openRow);

  const textarea = createElement(doc, 'textarea', { className: 'manual-input' });
  textarea.setAttribute('placeholder', '在这里粘贴摘要正文（40–20000 字符）');
  textarea.setAttribute('aria-label', '手动粘贴的摘要');
  textarea.value = options.draft;
  textarea.addEventListener('input', () => options.onDraft(textarea.value));
  textarea.addEventListener('focus', () => options.onFocus?.());
  textarea.addEventListener('blur', () => options.onBlur?.());
  box.append(textarea);

  const save = createElement(doc, 'button', { text: '保存摘要', className: 'primary' });
  save.setAttribute('type', 'button');
  save.addEventListener('click', () => options.onSave());
  openRow.append(save);

  const message = createElement(doc, 'p', { className: 'manual-message' });
  message.textContent = options.message ?? '';
  box.append(message);

  return {
    element: box,
    textarea,
    setMessage(text: string) {
      message.textContent = text;
    },
  };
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
): { row: DomElement; cell: DomElement; setOpen(open: boolean): void } {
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
  if (!lines && sections.length) cell.append(createElement(doc, 'p', { text: '没有更多内容。', className: 'muted' }));
  row.append(cell);
  return {
    row,
    cell,
    setOpen(open: boolean) {
      row.hidden = !open;
    },
  };
}

/** 点击行展开/收起详情；点到行内控件（复选框、按钮、输入框）时不切换。 */
function attachRowExpand(tr: DomElement, setOpen: (open: boolean) => void): void {
  tr.addEventListener('click', (event) => {
    const tag = (event.target as { tagName?: string } | null)?.tagName;
    if (tag && ['INPUT', 'BUTTON', 'LABEL', 'A', 'SELECT', 'TEXTAREA'].includes(tag)) return;
    setOpen(tr.getAttribute('data-expanded') !== 'true');
  });
}

export function mountScanWindow(options: ScanWindowOptions): () => void {
  const doc = options.doc ?? currentDocument();
  if (!doc) return () => undefined;
  const win = options.win ?? currentWindow();
  const controller = options.controller;
  let metricTemplate = options.metricTemplate ?? null;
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
  const fieldInputs = SCAN_COLUMNS.map(def => ({ column: def.key, input: doc.getElementById(def.id) }));

  /** 手动摘要输入框的草稿：重画列表时保留用户已经粘贴的内容。 */
  const manualDrafts = new Map<string, string>();
  const manualMessages = new Map<string, string>();
  /** 已展开的条目：重画列表后仍保持展开，正在粘贴的输入框不会被收起。 */
  const expandedKeys = new Set<string>();
  /** 正在输入手动摘要的条目：重画后把焦点还给它，避免打字被打断。 */
  let focusedManualKey: string | null = null;
  /** 输入摘要期间收到的状态变化：等输入结束再重画，否则输入框会被换掉。 */
  let pendingRender = false;

  const render = (): void => {
    const state = controller.state;
    for (const { column, input } of fieldInputs) if (input) { input.checked = columnEnabled(state.fields, column); input.disabled = canCancel(state); }
    fillButton.disabled = !canFill(state);
    cancelButton.disabled = !canCancel(state);
    const notice = statusLine(state);
    setStatusLine(status, notice);
    status.hidden = !notice;
    setProgress(progress, state.progress.completed, state.progress.total, state.progress.currentLabel);
    const meter = doc.getElementById('progress-meter');
    meter?.setAttribute('max', String(Math.max(1, state.progress.total)));
    meter?.setAttribute('value', String(state.progress.completed));

    rows.replaceChildren();
    if (!state.rows.length) {
      // 列数固定为 11（文献 + 10 个字段列），与表头保持一致。
      rows.append(emptyRow(doc, 11, state.phase === 'idle' ? '正在读取本地状态…' : '没有可显示的条目。'));
      return;
    }
    for (const [rowIndex, row] of state.rows.entries()) {
      const tr = doc.createElement('tr');
      tr.setAttribute('data-key', itemKeyOf(row.item));
      tr.setAttribute('data-row-parity', rowIndex % 2 ? 'odd' : 'even');
      const title = options.resolveTitle?.(row.item) ?? row.label;
      const titleNode = titleCell(doc, title, row.label, [formatYear(row.year), row.journalTitle ?? '期刊未知']);
      tr.append(titleNode);
      if (row.unsupportedReason) {
        const unsupported = createElement(doc, 'td', { text: row.unsupportedReason, className: 'cell cell-partial' });
        unsupported.setAttribute('colspan', '10');
        tr.append(unsupported);
        rows.append(tr);
        continue;
      }

      const statistics = row.citations.value?.statistics ?? null;
      const citing = row.stored.citationCounts.citing ?? statistics?.citingWorks ?? null;
      const referenced = row.stored.citationCounts.referenced ?? statistics?.referencedWorks ?? null;
      const key = itemKeyOf(row.item);
      if (state.activeItemKey === key) {
        tr.setAttribute('aria-busy', 'true');
      }
      /**
       * 单元格下方的一句提示。
       *
       * 分区与被引/参考文献列不写提示：这两列的分页/多体系本身没查完是常态，
       * 未查完用数字后的「+」表示（见 renderCitationCountCell / renderQuartileCell）。
       * IF 列仍保留提示（例如「未配置 IF 数据源」）。
       */
      const withProgress = (cell: DomElement, field: ScanField, quiet = false): DomElement => {
        if (state.activeItemKey === key && state.activeFields.includes(field)) {
          cell.append(createElement(doc, 'span', { text: '补全中…', className: 'cell-progress' }));
          cell.setAttribute('aria-busy', 'true');
        } else if (row.fieldMessages?.[field] && !quiet) {
          cell.append(createElement(doc, 'span', { text: row.fieldMessages[field], className: 'cell-message' }));
        }
        return cell;
      };
      const hasAbstract = Boolean(row.existingAbstract?.trim());
      const doiUrl = doiUrlOf(row);
      const abstractView = abstractCell(row);
      const fulltextView = fulltextCell(row);

      // Top / 分区 / IF 用本次抓到的指标，没抓到时退回库里已保存的指标。
      const metricState = metricStateFor(row);
      const metrics = row.stored.metrics.length ? row.stored.metrics : row.metrics.value ?? [];
      const topView = renderTopFromMetrics(metrics, metricState);
      const countryView = renderCountryCell(row.stored.affiliation?.institutions ?? [], row.stored.affiliation?.countries ?? []);
      const institutionView = renderInstitutionCell(row.stored.affiliation?.institutions ?? []);
      // 分区还缺体系时在文字后加「+」：表示下次补全会继续补，不再在单元格下面写说明文字。
      const quartilePending = metrics.length > 0
        && missingJournalSystems(metrics, ['jcr_quartile', 'cas_major', 'cas_minor']).length > 0;
      const quartileView = renderQuartileCell(metrics, metricState, metricTemplate, quartilePending);
      const ifView = renderImpactFactorCell(metrics, metricState);
      const citingView = renderCitationCountCell(citing, 'citing', row.stored.citationPending?.citing === true);
      const referencedView = renderCitationCountCell(referenced, 'referenced', row.stored.citationPending?.referenced === true);
      // 期刊名称：直接取条目里的 publicationTitle（每个期刊论文都有），不补写。
      const journalName = row.journalName?.trim() ?? '';
      const journalNameView: CellView = journalName
        ? { tone: 'value', text: journalName, hint: journalName }
        : { tone: 'empty', text: '无', hint: '条目里没有期刊名称' };

      // 摘要列没有摘要时给一个「粘贴」入口；点它展开详情行并聚焦输入框。
      let openManual = (): void => undefined;
      if (hasAbstract) {
        tr.append(withProgress(cellFromView(doc, abstractView), 'abstract'));
      } else {
        tr.append(withProgress(missingAbstractCell(doc, () => openManual()), 'abstract'));
      }

      for (const [view, field, quiet] of [
        [fulltextView, 'fulltext', false],
        [citingView, 'citations', true],
        [referencedView, 'citations', true],
        [topView, 'metrics', false],
        [countryView, 'affiliation', false],
        [institutionView, 'affiliation', false],
        // 期刊名称排在机构与分区之间
        [journalNameView, 'metrics', false],
        [quartileView, 'metrics', true],
        [ifView, 'metrics', false],
      ] as Array<[CellView, ScanField, boolean]>) {
        tr.append(withProgress(cellFromView(doc, view), field, quiet));
      }

      // 详情行：展开时补上被列宽省略的内容（完整标题、国家、机构、期刊名称、分区），
      // 并放手动粘贴摘要的输入区。
      const detail = detailRow(doc, 11, [
        { label: '完整标题', text: title },
        { label: '国家', text: countryView.tone === 'empty' ? null : countryView.text },
        { label: '机构', text: institutionView.tone === 'empty' ? null : institutionView.hint },
        { label: '期刊名称', text: journalName || null },
        {
          label: '分区',
          text: quartileView.tone === 'empty' ? null : quartileView.hint ?? quartileView.text,
        },
      ]);
      detail.row.setAttribute('data-row-parity', rowIndex % 2 ? 'odd' : 'even');
      let manual: ManualSection | null = null;
      if (!hasAbstract) {
        manual = manualAbstractSection({
          doc,
          doiUrl,
          draft: manualDrafts.get(key) ?? '',
          message: manualMessages.get(key) ?? null,
          onDraft: (text) => manualDrafts.set(key, text),
          onFocus: () => {
            focusedManualKey = key;
          },
          onBlur: () => {
            if (focusedManualKey === key) focusedManualKey = null;
            // 输入期间攒下的状态变化在这里补一次，避免完成后列表一直是旧的。
            if (pendingRender) {
              pendingRender = false;
              render();
            }
          },
          onOpen: () => {
            if (!doiUrl) return;
            const opened = options.openExternal?.(doiUrl) ?? false;
            manual?.setMessage(
              opened ? `已在浏览器打开：${doiUrl}` : `无法打开浏览器，请手动访问：${doiUrl}`,
            );
          },
          onSave: () => {
            void (async () => {
              const result = await controller.manualAbstract({
                item: row.item,
                text: manualDrafts.get(key) ?? '',
                sourceUrl: doiUrl,
              });
              if (result.ok) {
                manualDrafts.delete(key);
                manualMessages.delete(key);
                return;
              }
              manualMessages.set(key, result.message);
              manual?.setMessage(result.message);
            })();
          },
        });
        detail.cell.append(manual.element);
      }

      const setOpen = (open: boolean): void => {
        tr.setAttribute('data-expanded', open ? 'true' : 'false');
        detail.setOpen(open);
        if (open) expandedKeys.add(key);
        else expandedKeys.delete(key);
      };
      openManual = () => {
        setOpen(true);
        manual?.textarea.focus();
      };
      attachRowExpand(tr, setOpen);
      // 重画后恢复展开状态；正在输入的那一条把焦点与光标还给输入框。
      setOpen(expandedKeys.has(key));
      if (manual && focusedManualKey === key) {
        const caret = manual.textarea.value.length;
        manual.textarea.focus();
        (manual.textarea as { setSelectionRange?(start: number, end: number): void }).setSelectionRange?.(
          caret,
          caret,
        );
      }

      rows.append(tr, detail.row);
    }
  };

  for (const { column, input } of fieldInputs) {
    input?.addEventListener('change', () => controller.toggleColumn(column, input.checked));
  }
  fillButton.addEventListener('click', () => {
    void controller.fillGaps();
  });
  cancelButton.addEventListener('click', () => controller.cancel());
  resetButton.addEventListener('click', () => controller.resetOptions());

  const syncTemplate = async () => {
    if (!options.readMetricTemplate) return;
    metricTemplate = await options.readMetricTemplate().catch(() => null); render();
  };
  void syncTemplate();
  win?.addEventListener('focus', () => { void syncTemplate(); });
  const fitHeaders = () => fitHeaderColumns(doc, 'rows');
  fitHeaders();
  win?.addEventListener('load', fitHeaders);
  win?.addEventListener('resize', fitHeaders);
  const unsubscribe = controller.subscribe(() => {
    // 正在手动粘贴摘要时不重画：补全进度会频繁触发重画，重画会替换输入框。
    if (focusedManualKey) {
      pendingRender = true;
      return;
    }
    render();
  });
  // 打开即显示本地状态，不需要先点按钮。
  render();
  void controller.refreshLocal();
  return () => {
    unsubscribe();
    controller.dispose();
  };
}
