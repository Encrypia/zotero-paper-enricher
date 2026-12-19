import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import { identityIssueReason } from '../../contracts/identity.js';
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
import {REFERENCE_ORDER_ICONS} from '../reference-order.js';
import type { ScanController } from '../scan-controller.js';
import { canCancel, canFill, canRetry, capabilities, statusLine } from '../scan-state.js';
import { JOURNAL_METRIC_COLUMNS, SCAN_COLUMNS, columnEnabled, itemKeyOf, journalMetricColumnsEnabled, type ScanColumn, type ScanField, type ScopeMode, type ScannedItem } from '../types.js';
import type { DomDocument, DomElement, DomWindow } from './dom-types.js';
import { currentDocument, currentWindow, requireElement } from './dom-types.js';
import {
  fitHeaderColumns,
  bindProgressItemLink,
  renderProgressItemLog,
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
  openFulltext?:(item:ItemRef,position:{number:number;total:number})=>Promise<void>;
  openLocalPdf?:(item:ItemRef)=>Promise<void>;
  /** 校验 DOI 能否真正解析（doi.org handle API）；展开条目时才调用。 */
  checkDoi?:(doi:string)=>Promise<{status:'valid'|'not_found'|'invalid'|'unknown';reason:string|null}>;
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

/** 关键词列：已写入的 `pe/kw:` 标签优先，否则显示本次查询结果。 */
function keywordCell(row: ScannedItem): CellView {
  const list = row.existingKeywords.length ? row.existingKeywords : (row.keywords.value?.keywords ?? []);
  if (list.length) return { tone: 'value', text: `${list.length} 个`, hint: list.join('、') };
  if (row.keywords.status === 'not_requested') return { tone: 'empty', text: '—', hint: '尚未查询关键词' };
  if (row.keywords.status === 'failed') return { tone: 'empty', text: '失败', hint: row.keywords.error?.message ?? '关键词查询失败' };
  return { tone: 'empty', text: '无', hint: row.keywords.note ?? '未找到作者关键词' };
}

/** 条目的 DOI 页面；没有 DOI 时为 null。 */
function doiUrlOf(row: ScannedItem): string | null {
  const doi = row.identity.value?.doi?.trim();
  return doi ? `https://doi.org/${doi}` : null;
}

/** 详情里 DOI 行：DOI 本体 + 校验结论（有结论才追加，避免只显示一串数字）。 */
function doiDetailText(
  doi: string | null,
  issue: import('../../contracts/identity.js').IdentityIssueKind | null | undefined,
  checked: { status: 'valid' | 'not_found' | 'invalid' | 'unknown'; reason: string | null } | undefined,
): string | null {
  if (!doi) return issue ? identityIssueReason(issue) : null;
  if (issue) return `${doi} — ${identityIssueReason(issue)}`;
  if (!checked) return `${doi} — 正在校验…`;
  switch (checked.status) {
    case 'valid':
      return `${doi} — 可解析`;
    case 'not_found':
      return `${doi} — doi.org 未找到（可能写错或未注册）`;
    case 'invalid':
      return `${doi} — ${checked.reason ?? '无效'}`;
    default:
      return `${doi} — 暂时无法确认（网络问题，可稍后再试）`;
  }
}

/**
 * 把单元格变成「点开就编辑」的入口。
 *
 * 摘要与参考文献排序不再挂小按钮：整格可点，随时打开对应界面（有内容时带出来改，
 * 没有时就是新建），也不用管当前是否已经补全或已经排好序。
 */
function makeClickable(cell: DomElement, hint: string, onOpen: () => void): DomElement {
  cell.className = `${cell.className} cell-clickable`;
  cell.title = [hint, cell.title].filter(Boolean).join('；');
  cell.setAttribute('role', 'button');
  cell.setAttribute('tabindex', '0');
  cell.addEventListener('click', (event) => {
    // 别让点击冒泡成「展开/收起详情行」。
    event.preventDefault?.();
    event.stopPropagation?.();
    onOpen();
  });
  cell.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onOpen();
  });
  return cell;
}

interface ManualSection {
  element: DomElement;
  textarea: DomElement;
  setMessage(text: string): void;
}

/**
 * 摘要编辑区：随时可用。
 *
 * 没有摘要时是「粘贴新的」，已有摘要时把原文带出来直接改（保存会覆盖库里的内容）。
 */
function manualAbstractSection(options: {
  doc: DomDocument;
  doiUrl: string | null;
  draft: string;
  existingText: string | null;
  message: string | null;
  onDraft: (text: string) => void;
  onOpen: () => void;
  onSave: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
}): ManualSection {
  const doc = options.doc;
  const box = createElement(doc, 'div', { className: 'manual-box' });
  const existing = options.existingText?.trim() ?? '';
  const hint = existing
    ? `当前摘要 ${existing.length} 字，直接在下面修改，保存后覆盖库里这一条；点「打开 DOI 页面」可回原文核对。`
    : '点「打开 DOI 页面」在浏览器里复制摘要，粘贴到下面后保存。';
  box.append(createElement(doc, 'p', { text: hint, className: 'manual-hint' }));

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
  textarea.setAttribute('placeholder', '在这里粘贴摘要正文（1–20000 字符）');
  textarea.setAttribute('aria-label', '手动粘贴的摘要');
  textarea.value = options.draft || existing;
  textarea.addEventListener('input', () => options.onDraft(textarea.value));
  textarea.addEventListener('focus', () => options.onFocus?.());
  textarea.addEventListener('blur', () => options.onBlur?.());
  box.append(textarea);

  const save = createElement(doc, 'button', { text: '保存摘要', className: 'primary' });
  save.setAttribute('type', 'button');
  save.addEventListener('mousedown', (event) => event.preventDefault());
  save.addEventListener('click', () => { if (!save.disabled) options.onSave(); });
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

/** 全文列：显示本地 PDF 页数；没有全文显示「无」。补全只检测，不下载。 */
function fulltextCell(row: ScannedItem): CellView {
  if (!row.localFulltext) return { tone: 'empty', text: '无', hint: '本地没有可读 PDF；补全只检测，不下载' };
  const pages = row.localFulltextPages;
  return {
    tone: 'value',
    text: (pages === null ? '有' : `${pages} 页`)+(row.pdfVerified&&!row.pdfIssue?'':'*'),
    hint: row.pdfIssue?'*：PDF 与条目题名不符，点击查看并拆分':!row.pdfVerified?'*：尚未核实 PDF 与条目的对应关系':null,
  };
}

/** 展开后的详情行：整行宽度显示完整内容，避免挤在窄列里。 */
function detailRow(
  doc: DomDocument,
  columns: number,
  sections: ReadonlyArray<{ label: string; text: string | null }>,
): { row: DomElement; cell: DomElement; update(sections: ReadonlyArray<{ label: string; text: string | null }>): void; setOpen(open: boolean): void } {
  const row = doc.createElement('tr');
  row.className = 'detail-row';
  row.hidden = true;
  const cell = createElement(doc, 'td', { className: 'cell cell-detail' });
  cell.setAttribute('colspan', String(columns));
  const content = createElement(doc, 'div');
  const update = (sections: ReadonlyArray<{ label: string; text: string | null }>): void => {
  content.replaceChildren();
  let lines = 0;
  for (const section of sections) {
    const text = section.text?.trim();
    if (!text) continue;
    content.append(createElement(doc, 'p', { text: `${section.label}：${text}`, className: 'detail-line' }));
    lines += 1;
  }
  if (!lines && sections.length) content.append(createElement(doc, 'p', { text: '没有更多内容。', className: 'muted' }));
  };
  update(sections);
  cell.append(content);
  row.append(cell);
  return {
    row,
    cell,
    update,
    setOpen(open: boolean) {
      row.hidden = !open;
    },
  };
}

/** 点击行展开/收起详情；点到行内控件（复选框、按钮、输入框）时不切换。 */
function attachRowExpand(tr: DomElement, setOpen: (open: boolean) => void): void {
  tr.addEventListener('click', (event) => {
    const tag = (event.target as { tagName?: string } | null)?.tagName?.toUpperCase();
    if (tag && ['INPUT', 'BUTTON', 'LABEL', 'A', 'SELECT', 'TEXTAREA'].includes(tag)) return;
    setOpen(tr.getAttribute('data-expanded') !== 'true');
  });
}

/**
 * 从进度的第二行里取出「已导入 / 总数」，用于第一行内联显示。
 *
 * 引用/被引抓取时第二行长这样：`论文标题 · 参考文献 · OpenAlex 已保存 112/1124`；
 * 只有总数未知时才退化成「已保存 N 条」，这时只显示条数。
 */
export function progressCountSuffix(label: string | null | undefined): string {
  const detail = label?.split('\n')[1] ?? '';
  if (!detail) return '';
  const pair = /(\d+)\s*\/\s*(\d+)/.exec(detail);
  if (pair) return `（${pair[1]}/${pair[2]}）`;
  const single = /已保存\s*(\d+)\s*条/.exec(detail);
  return single ? `（${single[1]} 条）` : '';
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
  const retryButton = requireElement(doc, 'btn-retry');
  bindProgressItemLink(doc,'rows',()=>controller.state.activeItemKey);
  const resetButton = requireElement(doc, 'btn-reset-options');
  const clearDoiCacheButton = doc.getElementById('btn-clear-doi-cache');
  // 期刊名称 / 分区 / IF 共用表头上的一个开关；其余列各自一个。
  const journalMetricInput = doc.getElementById('field-journalName')
    ?? doc.getElementById('field-metrics')
    ?? doc.getElementById('field-impactFactor');
  /**
   * 表头勾选框 → 要切换的列。
   *
   * 期刊名称 / 分区 / IF 共用**一个**勾选框（`field-journalName`）：三列的数据来自同一次
   * 期刊查询，所以只能整体开关；其余列各自一个。
   */
  const fieldInputs: Array<{ column: ScanColumn; input: DomElement | null; toggles: readonly ScanColumn[] }> = [
    ...SCAN_COLUMNS
      .filter(def => !(JOURNAL_METRIC_COLUMNS as readonly string[]).includes(def.key))
      .map(def => ({ column: def.key, input: doc.getElementById(def.id), toggles: [def.key] as readonly ScanColumn[] })),
    { column: 'journalName', input: journalMetricInput, toggles: JOURNAL_METRIC_COLUMNS },
  ];

  /** 手动摘要输入框的草稿：重画列表时保留用户已经粘贴的内容。 */
  const manualDrafts = new Map<string, string>();
  const manualMessages = new Map<string, string>();
  /** 打开编辑区时条目里的摘要，用于保存前判断别处有没有改过。 */
  const manualBaselines = new Map<string, string | null>();
  /** 已展开的条目：重画列表后仍保持展开，正在粘贴的输入框不会被收起。 */
  const expandedKeys = new Set<string>();
  /** 展开条目后查到的 DOI 可解析性结论（只对展开过的条目查，避免对整表发请求）。 */
  const doiChecks = new Map<string, { status: 'valid' | 'not_found' | 'invalid' | 'unknown'; reason: string | null }>();
  const doiChecking = new Set<string>();
  const manualKeys = new Set<string>();
  const pdfMenuKeys=new Set<string>();
  const pdfMessages=new Map<string,string>();
  const referenceOrderBaseline=new Map<string,boolean|undefined>();
  let observedPhase=controller.state.phase;
  const initialValues = new Map<string, string[]>();
  // 查询与进度只更新发生变化的行；详情/输入框保持原节点，滚动和光标不受影响。
  const rendered = new Map<string, { source: ScannedItem; stamp: string; tr: DomElement;
    detail: ReturnType<typeof detailRow> | null; manual: ManualSection | null; hasAbstract: boolean }>();
  let order = '';
  const changeMarks=new Map<string,Map<number,string>>();

  const render = (): void => {
    const state = controller.state;
    if (clearDoiCacheButton) {
      const cacheSize = controller.doiCacheSize();
      clearDoiCacheButton.textContent = `清除无效 DOI 缓存${cacheSize ? `（${cacheSize}）` : ''}`;
    }
    for (const { column, input } of fieldInputs) if (input) { input.checked = (JOURNAL_METRIC_COLUMNS as readonly string[]).includes(column) ? journalMetricColumnsEnabled(state.fields) : columnEnabled(state.fields, column); input.disabled = capabilities(state).busy; }    fillButton.disabled = !canFill(state);
    cancelButton.disabled = !canCancel(state);
    retryButton.disabled = !canRetry(state);
    const notice = statusLine(state);
    setStatusLine(status, notice);
    status.title = notice;
    status.hidden = !notice;
    setProgress(progress, state.progress.completed, state.progress.total, doc.getElementById('progress-log') ? null : state.progress.currentLabel);
    const position=state.activeItemKey ? state.scope.items.findIndex(item=>itemKeyOf(item)===state.activeItemKey)+1 : 0;
    if(position>0)progress.textContent=`第 ${position}/${state.rows.length} 篇`;
    const meter = doc.getElementById('progress-meter');
    meter?.setAttribute('max', String(Math.max(1, state.progress.total)));
    meter?.setAttribute('value', String(state.progress.completed));

    const nextOrder = state.rows.map(row => itemKeyOf(row.item)).join('|');
    if (order !== nextOrder) { rows.replaceChildren(); rendered.clear(); order = nextOrder; }
    if (!state.rows.length) {
      rows.replaceChildren(emptyRow(doc, SCAN_COLUMNS.length+2, state.phase === 'idle' ? '正在读取本地状态…' : '没有可显示的条目。'));
      return;
    }
    for (const [rowIndex, row] of state.rows.entries()) {
      const key = itemKeyOf(row.item);
      const stamp = `${state.phase==='running'&&state.activeItemKey===key?'active':'idle'}|${state.activeItemKey === key ? state.activeFields.join(',') : ''}|${metricTemplate}|${JSON.stringify(row.fieldMessages)}|${pdfMessages.get(key)??''}|${row.identityIssue??''}|${doiChecks.get(key)?.status??''}`;
      const previous = rendered.get(key);
      if (previous?.source === row && previous.stamp === stamp) {
        continue;
      }
      const tr = doc.createElement('tr');
      tr.setAttribute('data-key', itemKeyOf(row.item));
      if(row.newlyCreated)tr.setAttribute('data-new-item','true');
      if(row.identityIssue)tr.setAttribute('data-doi-issue',row.identityIssue);
      tr.setAttribute('data-row-parity', rowIndex % 2 ? 'odd' : 'even');
      const title = options.resolveTitle?.(row.item) ?? row.label;
      const titleNode = titleCell(doc, title, row.label, [formatYear(row.year), row.journalTitle ?? '期刊未知']);
      // 中文期刊/学位论文：直接在题名下写清楚为什么不查海外库，避免看到空格以为是失败。
      if (row.routeHint) titleNode.append(createElement(doc, 'span', { text: row.routeHint, className: 'cell-hint' }));
      tr.append(createElement(doc, 'td', {text:String(rowIndex + 1),className:'cell cell-number'}), titleNode);
      if (row.unsupportedReason) {
        const unsupported = createElement(doc, 'td', { text: row.unsupportedReason, className: 'cell cell-partial' });
        unsupported.setAttribute('colspan', String(SCAN_COLUMNS.length));
        tr.append(unsupported);
        if (previous) { previous.tr.replaceWith(tr); previous.detail?.row.remove(); }
        else rows.append(tr);
        rendered.set(key, { source: row, stamp, tr, detail: null, manual: null, hasAbstract: false });
        continue;
      }

      const statistics = row.citations.value?.statistics ?? null;
      const citing = row.stored.citationCounts.citing ?? statistics?.citingWorks ?? null;
      const referenced = row.stored.citationCounts.referenced ?? statistics?.referencedWorks ?? null;
      if (state.phase==='running' && state.activeItemKey === key) {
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
          cell.title = [cell.title, '补全中…'].filter(Boolean).join('；');
          cell.setAttribute('aria-busy', 'true');
        } else if (row.fieldMessages?.[field] && !quiet) {
          cell.title = [cell.title, row.fieldMessages[field]].filter(Boolean).join('；');
        }
        return cell;
      };
      const hasAbstract = Boolean(row.existingAbstract?.trim());
      const doiUrl = doiUrlOf(row);
      const doiValue = row.identity.value?.doi?.trim() ?? null;
      /**
       * 向 doi.org 确认 DOI 能不能解析。
       *
       * 只看格式会把 `10.1364/col.17.020007` 这种「格式合法但没注册」的 DOI 当成有效，
       * 用户点链接才发现「DOI 未找到」。示例/测试 DOI（如 `10.1000/zoterotest`）由
       * `assessDoi()` 直接判为无效，不查网络。展开条目时才查，避免对整表发请求。
       */
      const ensureDoiChecked = (): void => {
        if (!doiValue || !options.checkDoi || doiChecks.has(key) || doiChecking.has(key)) return;
        doiChecking.add(key);
        void options.checkDoi(doiValue)
          .then((result) => { doiChecks.set(key, result); })
          .catch(() => { doiChecks.set(key, { status: 'unknown', reason: null }); })
          .finally(() => { doiChecking.delete(key); render(); });
      };
      if (doiValue && expandedKeys.has(key)) ensureDoiChecked();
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
      const citingView = renderCitationCountCell(citing, 'citing', row.stored.citationPending?.citing === true, false, row.stored.citationEdgeCounts?.citing ?? null);
      const referencedView = renderCitationCountCell(referenced, 'referenced', row.stored.citationPending?.referenced === true, false, row.stored.citationEdgeCounts?.referenced ?? null);
      const referenceOrderView:CellView=(referenced??0)>0?{tone:'value',text:row.stored.referenceOrderConfirmed===true?REFERENCE_ORDER_ICONS.confirmed:REFERENCE_ORDER_ICONS.unconfirmed,hint:row.stored.referenceOrderConfirmed===true?'已按实际参考文献编号排序':'未按实际参考文献编号排序'}:{tone:'empty',text:'—',hint:null};
      // 期刊名称：直接取条目里的 publicationTitle（每个期刊论文都有），不补写。
      const journalName = row.journalName?.trim() ?? '';
      const journalNameView: CellView = journalName
        ? { tone: 'value', text: journalName, hint: journalName }
        : { tone: 'empty', text: '无', hint: '条目里没有期刊名称' };

      // 摘要列整格可点：不论有没有摘要，点一下都打开摘要编辑区（有内容就带出来改）。
      let openManual = (): void => undefined;
      tr.append(withProgress(makeClickable(cellFromView(doc, abstractView), row.existingAbstract?.trim() ? '点击查看并修改摘要' : '点击粘贴摘要', () => openManual()), 'abstract'));
      tr.append(withProgress(cellFromView(doc, keywordCell(row)), 'keywords', true));

      let openPdfMenu=():void=>undefined;
      const fulltextTd=withProgress(makeClickable(cellFromView(doc,fulltextView),'点击在 Zotero 中打开正文 PDF',()=>{
        // 缺正文或身份异常时仍提供原有的导入、拆分与浏览器入口。
        if (!row.localFulltext || row.pdfIssue) { openPdfMenu(); return; }
        if (!options.openLocalPdf) { pdfMessages.set(key,'Zotero PDF 阅读器不可用'); render(); return; }
        void options.openLocalPdf(row.item).catch(error=>{pdfMessages.set(key,String(error));render();});
      }),'fulltext');
      if (pdfMessages.has(key)) fulltextTd.title = `${fulltextTd.title}；${pdfMessages.get(key)}`;
      tr.append(fulltextTd);
      for (const [view, field, quiet, editKind] of [
        [citingView, 'citations', true],
        [referencedView, 'citations', true],
        [referenceOrderView, 'citations', true],
        [topView, 'metrics', false],
        [countryView, 'affiliation', false],
        [institutionView, 'affiliation', false],
        // 期刊名称排在机构与分区之间；点一下打开期刊二级窗口
        [journalNameView, 'metrics', false, 'journal'],
        [quartileView, 'metrics', true],
        [ifView, 'metrics', false],
      ] as Array<[CellView, ScanField, boolean, string?]>) {
        const cell = withProgress(cellFromView(doc, view), field, quiet);
        // 第四项标记这一格可点开哪个二级窗口（当前只有期刊）。
        if (editKind) cell.setAttribute('data-edit-kind', editKind);
        tr.append(cell);
      }

      for(const [index,direction,label] of [[5,'citations','被引文献'],[6,'references','参考文献']] as const){
        const cell=tr.children[index]!;
        makeClickable(cell,`点击查看${label}列表`,()=>{void controller.sortReferences(row.item,direction).then(result=>{if(!result.ok)cell.title=result.message})});
      }
      // 期刊名称格也可点：打开与「国家列表」同一形态的期刊窗口。
      for(const cell of tr.children){
        if(cell.getAttribute('data-edit-kind')!=='journal')continue;
        makeClickable(cell,'点击搜索库内期刊并绑定',()=>{void controller.editJournals(row.item).then(result=>{if(!result.ok)cell.title=result.message})});
      }
      for(const [index,kind,label] of [[9,'country','国家'],[10,'institution','机构']] as const){
        const cell=tr.children[index]!;
        makeClickable(cell,`点击编辑${label}列表`,()=>{void controller.editAffiliations(row.item,kind).then(result=>{if(!result.ok)cell.title=result.message})});
      }
      if((referenced??0)>0){
        // 排序列整格可点：已排好序（✓）也能再点开调整，不再挂「排序」小按钮。
        const cell=tr.children[7]!;
        makeClickable(cell,'点击查看并调整参考文献排序',()=>{
          const phase=controller.state.phase;
          if(phase==='running'||phase==='scanning'||phase==='cancelling'){cell.title='请先停止当前任务再排序';return;}
          void controller.sortReferences(row.item,'references',true).then(result=>{if(!result.ok)cell.title=result.message});
        });
      }

      // 详情行：展开时补上被列宽省略的内容（完整标题、国家、机构、期刊名称、分区），
      // 并放手动粘贴摘要的输入区。
      const sections = [
        { label: '完整标题', text: title },
        { label: 'DOI', text: doiDetailText(doiValue, row.identityIssue, doiChecks.get(key)) },
        { label: '摘要', text: row.existingAbstract ?? null },
        { label: '关键词', text: keywordCell(row).hint ?? null },
        ...Object.entries(row.fieldMessages ?? {}).filter(([, message]) => Boolean(message)).map(([field, message]) => ({label: field === 'metrics' ? '期刊信息' : field === 'affiliation' ? '机构与国家' : '补全说明', text: message ?? null})),
        { label: '国家', text: countryView.tone === 'empty' ? null : countryView.text },
        { label: '机构', text: institutionView.tone === 'empty' ? null : institutionView.hint },
        { label: '期刊名称', text: journalName || null },
        {
          label: '分区',
          text: quartileView.tone === 'empty' ? null : quartileView.hint ?? quartileView.text,
        },
      ];
      const reuseDetail = previous?.detail && previous.hasAbstract === hasAbstract;
      const detail = reuseDetail ? previous.detail! : detailRow(doc, SCAN_COLUMNS.length+2, sections);
      if (reuseDetail) detail.update(sections);
      detail.cell.querySelector('.pdf-issue-menu')?.remove();
      let pdfMenu:DomElement|null=null;
      const browser=createElement(doc,'button',{text:'在浏览器中打开'});browser.setAttribute('type','button');browser.disabled=!doiUrl||(!options.openExternal&&!options.openFulltext);
      // 已知 DOI 解析不了时，别让用户以为点开就能看到文章。
      const doiCheck=doiChecks.get(key);
      if(doiCheck&&(doiCheck.status==='not_found'||doiCheck.status==='invalid'))browser.title='该 DOI 在 doi.org 无法解析，打开可能显示“DOI 未找到”';
      browser.addEventListener('click',()=>{
        if(options.openFulltext){browser.disabled=true;void options.openFulltext(row.item,{number:rowIndex+1,total:state.rows.length}).catch(error=>{pdfMessages.set(key,String(error));render();}).finally(()=>{browser.disabled=false});}
        else if(doiUrl&&!options.openExternal?.(doiUrl))browser.title='无法打开浏览器';
      });
      if(row.pdfIssue){
        const issue=row.pdfIssue;pdfMenu=createElement(doc,'div',{className:'pdf-issue-menu'});
        pdfMenu.append(createElement(doc,'p',{text:`条目文献：${issue.itemTitle}`}));
        if(issue.itemDoi)pdfMenu.append(createElement(doc,'p',{text:`条目 DOI：${issue.itemDoi}`}));
        pdfMenu.append(createElement(doc,'p',{text:`PDF 文献：${issue.pdfTitle}`}));
        pdfMenu.append(createElement(doc,'p',{text:`PDF DOI：${issue.pdfDoi??'未确认'}`}));
        const split=createElement(doc,'button',{text:'拆分为两篇文献'}),close=createElement(doc,'button',{text:'关闭'}),message=createElement(doc,'p',{className:'pdf-issue-message'});
        split.setAttribute('type','button');close.setAttribute('type','button');
        message.textContent=pdfMessages.get(key)??'';
        split.disabled=canCancel(state);split.addEventListener('click',()=>{split.disabled=true;void controller.resolvePdfIssue(row.item).then(result=>{pdfMessages.set(key,result.message);render();}).catch(error=>{pdfMessages.set(key,String(error));render();});});
        close.addEventListener('click',()=>{pdfMenuKeys.delete(key);if(pdfMenu)pdfMenu.hidden=true;detail.setOpen(expandedKeys.has(key)||manualKeys.has(key));});
        pdfMenu.append(browser,split,close,message);pdfMenu.hidden=!pdfMenuKeys.has(key);detail.cell.append(pdfMenu);
      }else{
        pdfMenu=createElement(doc,'div',{className:'pdf-issue-menu'});
        pdfMenu.append(createElement(doc,'p',{text:row.localFulltext?`PDF：${fulltextView.text}`:'暂无本地 PDF（补全不会自动下载；可右键「查找全文」或导入已下载的 PDF）'}));
        const message=createElement(doc,'p',{className:'pdf-issue-message'});message.textContent=pdfMessages.get(key)??'';
        pdfMenu.append(browser);
        if(!row.localFulltext){
          const importPdf=createElement(doc,'button',{text:'导入已下载 PDF'});importPdf.setAttribute('type','button');importPdf.disabled=capabilities(state).busy;
          importPdf.addEventListener('click',()=>{importPdf.disabled=true;void controller.importLocalPdf(row.item).then(result=>{pdfMessages.set(key,result.message);render();importPdf.disabled=false;});});
          pdfMenu.append(importPdf);
        }
        // 中文期刊与学位论文：海外库不覆盖，用机构权限在 CNKI/万方检索，下载后用「导入已下载 PDF」挂回来。
        for(const target of row.cnSearch ?? []){
          const button=createElement(doc,'button',{text:target.label});button.setAttribute('type','button');button.disabled=!options.openExternal;
          button.addEventListener('click',()=>{if(options.openExternal?.(target.url))return;button.title='无法打开浏览器';});
          pdfMenu.append(button);
        }
        const close=createElement(doc,'button',{text:'关闭'});close.setAttribute('type','button');
        close.addEventListener('click',()=>{pdfMenuKeys.delete(key);if(pdfMenu)pdfMenu.hidden=true;detail.setOpen(expandedKeys.has(key)||manualKeys.has(key));});
        pdfMenu.append(close,message);pdfMenu.hidden=!pdfMenuKeys.has(key);detail.cell.append(pdfMenu);
      }
      detail.row.setAttribute('data-row-parity', rowIndex % 2 ? 'odd' : 'even');
      let manual: ManualSection | null = reuseDetail ? previous.manual : null;
      if (!manual) {
        // 打开编辑区时条目里的摘要就是「基准」：保存时用它判断别处有没有改过。
        manualBaselines.set(key, row.existingAbstract ?? null);
        manual = manualAbstractSection({
          doc,
          doiUrl,
          draft: manualDrafts.get(key) ?? '',
          existingText: row.existingAbstract ?? null,
          message: manualMessages.get(key) ?? null,
          onDraft: (text) => manualDrafts.set(key, text),
          onOpen: () => {
            if (!doiUrl) return;
            const opened = options.openExternal?.(doiUrl) ?? false;
            manual?.setMessage(
              opened ? `已在浏览器打开：${doiUrl}` : `无法打开浏览器，请手动访问：${doiUrl}`,
            );
          },
          onSave: () => {
            void (async () => {
              const save = manual?.element.querySelector('button.primary');
              if (save) save.disabled = true;
              manual?.setMessage('正在保存摘要…');
              const result = await controller.manualAbstract({
                item: row.item,
                text: manual?.textarea.value ?? manualDrafts.get(key) ?? '',
                sourceUrl: doiUrl,
                expectedCurrentValue: manualBaselines.get(key) ?? null,
              });
              if (save) save.disabled = false;
              if (result.ok) {
                manualDrafts.delete(key);
                manualMessages.delete(key);
                manualBaselines.set(key, row.existingAbstract ?? null);
                return;
              }
              manualMessages.set(key, result.message);
              manual?.setMessage(result.message);
            })();
          },
        });
        detail.cell.append(manual.element);
      }

      if (manual) manual.element.hidden = !manualKeys.has(key);
      const setOpen = (open: boolean): void => {
        tr.setAttribute('data-expanded', open ? 'true' : 'false');
        detail.setOpen(open || manualKeys.has(key)||pdfMenuKeys.has(key));
        if (detail.cell.children[0]) detail.cell.children[0].hidden = !open;
        if (open) expandedKeys.add(key);
        else expandedKeys.delete(key);
      };
      openPdfMenu=()=>{manualKeys.delete(key);if(manual)manual.element.hidden=true;pdfMenuKeys.add(key);if(pdfMenu)pdfMenu.hidden=false;setOpen(false);};
      openManual = () => {
        pdfMenuKeys.delete(key);if(pdfMenu)pdfMenu.hidden=true;
        manualKeys.add(key);
        if (manual) manual.element.hidden = false;
        setOpen(false);
        manual?.textarea.focus();
      };
      attachRowExpand(tr, (open) => {
        pdfMenuKeys.delete(key);if(pdfMenu)pdfMenu.hidden=true;
        manualKeys.delete(key);
        if (manual) manual.element.hidden = true;
        setOpen(open);
        // 展开后才校验 DOI：列表里每一行都查会白跑一遍网络。
        if (open) ensureDoiChecked();
      });
      // 仅替换当前变化的主行；输入框所属的详情行保留在原处。
      setOpen(expandedKeys.has(key));
      if (previous) {
        previous.tr.replaceWith(tr);
        if (!reuseDetail) previous.detail?.row.replaceWith(detail.row);
      } else {
        rows.append(tr, detail.row);
      }
      const values = [...tr.children].slice(2).map(cell => cell.textContent ?? '');
      const baseline = initialValues.get(key);
      if (!baseline) initialValues.set(key, values);
      else [...tr.children].slice(2).forEach((cell, i) => {
        /**
         * 比较内容与两种标记的语义不同：
         * - `*` 只是「PDF 与条目的对应关系尚未核实」，核实完就消失，内容一个字没变 → 不算更新；
         * - `+` 表示「这一方向还有没抓完的分页」，`+` 消失说明本次真的补齐了 → 要标成更新。
         * 所以判等时只抹掉 `*`；判「有没有值」时仍然两种都抹（`无+` 还是「无」）。
         */
        const content = (value: string) => value.replace(/\*/g, '').trim();
        const clean = (value: string) => value.replace(/[+*]/g, '').trim();
        const present = (value: string) => !/^(?:|无|无粘贴|—|失败|查询失败|未查询|\?)$/.test(clean(value));
        if (content(values[i] ?? '') !== content(baseline[i] ?? '') && present(values[i] ?? '') && cell.className.includes('cell-value')) {
          const mark=present(baseline[i] ?? '') ? 'updated' : 'added';
          let marks=changeMarks.get(key);if(!marks){marks=new Map();changeMarks.set(key,marks)}marks.set(i+2,mark);
          cell.setAttribute('data-change',mark);
        }
      });
      if((referenceOrderBaseline.get(key)===false||previous?.source.stored.referenceOrderConfirmed===false)&&row.stored.referenceOrderConfirmed===true){let marks=changeMarks.get(key);if(!marks){marks=new Map();changeMarks.set(key,marks)}marks.set(6,'updated');}
      for(const [index,mark]of changeMarks.get(key)??[])tr.children[index]?.setAttribute('data-change',mark);
      rendered.set(key, { source: row, stamp, tr, detail, manual, hasAbstract });
    }
    renderProgressItemLog(doc,'rows',state.activeItemKey,state.progress.currentLabel,progressCountSuffix(state.progress.currentLabel));
  };

  for (const { input, toggles } of fieldInputs) {
    if (!input) continue;
    input.addEventListener('change', () => {
      // 先记住目标值：第一次 toggle 会触发重画，重画会按「三列是否全开」改写 checked，
      // 如果循环里继续读 input.checked，后两列就会被改成相反的值。
      const target = input.checked;
      for (const column of toggles) controller.toggleColumn(column, target);
    });
  }
  fillButton.addEventListener('click', () => {
    void controller.fillGaps();
  });
  cancelButton.addEventListener('click', () => { controller.cancel(); render(); });
  retryButton.addEventListener('click', () => { void controller.retry(); });
  resetButton.addEventListener('click', () => controller.resetOptions());
  clearDoiCacheButton?.addEventListener('click', () => { controller.clearDoiCache(); render(); });

  const syncTemplate = async () => {
    if (!options.readMetricTemplate) return;
    metricTemplate = await options.readMetricTemplate().catch(() => null); render();
  };
  void syncTemplate();
  win?.addEventListener('focus', () => { void syncTemplate(); });
  const fitHeaders = () => {fitHeaderColumns(doc, 'rows');renderProgressItemLog(doc,'rows',controller.state.activeItemKey,controller.state.progress.currentLabel,progressCountSuffix(controller.state.progress.currentLabel));};
  fitHeaders();
  win?.addEventListener('load', fitHeaders);
  win?.addEventListener('resize', fitHeaders);
  // 服务通知不直接执行布局：同一帧内的进度/字段变化合并一次，给输入和滚动让出事件循环。
  let frame: number | null = null;
  let disposed = false;
  const unsubscribe = controller.subscribe(() => {
    const state=controller.state;
    if(state.phase==='running'&&observedPhase!=='running'){for(const [key,value]of rendered)initialValues.set(key,[...value.tr.children].slice(2).map(cell=>cell.textContent??''));referenceOrderBaseline.clear();for(const row of state.rows)referenceOrderBaseline.set(itemKeyOf(row.item),row.stored.referenceOrderConfirmed);}
    observedPhase=state.phase;
    if (!win?.requestAnimationFrame) { render(); return; }
    if (frame !== null) return;
    frame = win.requestAnimationFrame(() => { frame = null; if (!disposed) render(); });
  });
  // 打开即显示本地状态，不需要先点按钮。
  render();
  void controller.refreshLocal();
  return () => {
    disposed = true;
    if (frame !== null) win?.cancelAnimationFrame?.(frame);
    unsubscribe();
    controller.dispose();
  };
}
