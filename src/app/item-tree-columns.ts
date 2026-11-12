import type { ItemRef, WorkIdentity } from '../contracts/identity.js';
import type { JobContext } from '../contracts/jobs.js';
import type { JobLogger } from '../contracts/logging.js';
import type { JournalMetric } from '../contracts/metrics.js';
import type { ServiceMap } from '../contracts/services.js';
import { citationRecord, normalizeNoteVariants, type StoredCitationGraph } from '../contracts/storage.js';
import { inheritRemark } from './adapters/remark.js';
import {REFERENCE_ORDER_ICONS} from '../ui/reference-order.js';
import {
  renderCountryCell,
  renderInstitutionCell,
  renderImpactFactorCell,
  renderNoteCell,
  renderQuartileCell,
  renderTopFromMetrics,
} from '../ui/display.js';
import type { RuntimeItem, RuntimeMainWindow, RuntimeXulElement, RuntimeZotero } from './runtime.js';

/** 插件写入的作者关键词标签前缀（storage 统一加 `pe/`）。 */
const KEYWORD_TAG_PREFIX = 'pe/kw:';

/**
 * 从条目标签里取作者关键词。
 *
 * 只用同步内存数据（`getTags()`），所以列表滚动不会产生任何读取；
 * 关键词来自 OpenAlex/EuropePMC，不再有 AI 推断词。
 */
function authorKeywordTags(item: RuntimeItem): string {
  try {
    const tags = typeof item.getTags === 'function' ? item.getTags() : [];
    return tags
      .map(entry => String(entry?.tag ?? ''))
      .filter(tag => tag.startsWith(KEYWORD_TAG_PREFIX))
      .map(tag => tag.slice(KEYWORD_TAG_PREFIX.length).trim())
      .filter(Boolean)
      .join('、');
  } catch {
    return '';
  }
}

/**
 * 把插件的数据注册成 Zotero 条目列表的可选列。
 *
 * Zotero 的 `dataProvider` 必须是同步的，所以这里维护一个内存缓存：
 * - 命中缓存直接返回；
 * - 未命中时先返回空串，并在后台读取 storage（机构/简记/标签/已保存指标），
 *   完成后调用 `refreshColumns()` 让列表重画；
 * - 缓存按条目键失效：只有插件写过数据、新建条目或用户显式刷新时才重读，
 *   浏览文库本身不产生任何读取。
 */
export interface ItemTreeColumnOptions {
  zotero: RuntimeZotero;
  services: ServiceMap;
  logger: JobLogger;
  pluginID: string;
  createContext: (jobId: string) => JobContext;
  /** 插件资源根（例如 `chrome://paper-enricher/`），用于列菜单图标。 */
  iconBase?: string;
}

export interface ItemTreeColumnHandle {
  /** 注册全部列；Zotero 没有该 API 时返回 false。 */
  register(): boolean;
  unregister(): void;
  /**
   * 只重画可见行（不清缓存）。
   *
   * 关键词列的值直接来自条目标签，标签变化后重画一次就能看到，不需要重读任何记录。
   */
  refresh(): void;
  /**
   * 让这些条目的列值失效。
   *
   * 传条目时只重算这几条（写入钩子、新建条目、手动完整推送用）；不传时只清缓存，
   * 可见行会在下一次渲染时按需重新取数。
   */
  invalidate(items?: readonly ItemRef[]): void;
  /** 给主窗口挂列选择器装饰（把本插件的列收进专属子菜单）；返回解绑函数。 */
  attachWindow(window: RuntimeMainWindow): () => void;
}

type ColumnKey =
  | 'top'
  | 'country'
  | 'institution'
  | 'quartile'
  | 'impactFactor'
  | 'note'
  | 'keywords'
  | 'citing'
  | 'referenced';

const COLUMN_DEFINITIONS: ReadonlyArray<{ key: ColumnKey; dataKey: string; label: string; width: number }> = [
  { key: 'top', dataKey: 'peTop', label: 'Top', width: 56 },
  { key: 'citing', dataKey: 'peCiting', label: '被引', width: 56 },
  { key: 'referenced', dataKey: 'peReferenced', label: '参考文献', width: 80 },
  { key: 'country', dataKey: 'peCountry', label: '国家', width: 110 },
  { key: 'institution', dataKey: 'peInstitution', label: '机构', width: 64 },
  { key: 'quartile', dataKey: 'peQuartile', label: '分区', width: 130 },
  { key: 'impactFactor', dataKey: 'peImpactFactor', label: 'IF', width: 56 },
  { key: 'note', dataKey: 'peNote', label: '简记', width: 160 },
  { key: 'keywords', dataKey: 'peKeywords', label: 'AI 标签', width: 160 },
];

/** 列选择器里本插件专属的子菜单标题。 */
const PICKER_SUBMENU_LABEL = '列（Paper Enricher）';

type ColumnValues = Record<ColumnKey, string>;

const EMPTY_VALUES: ColumnValues = {
  top: '',
  country: '',
  institution: '',
  quartile: '',
  impactFactor: '',
  note: '',
  keywords: '',
  citing: '',
  referenced: '',
};

interface CacheEntry {
  values: ColumnValues;
  loadedAt: number;
  loading: boolean;
}

function itemKeyOf(item: ItemRef): string {
  return `${item.libraryId}/${item.itemKey}`;
}

function journalKeyOf(journal: WorkIdentity['journal'] | null, item: ItemRef): string {
  return journal?.issn ?? journal?.issnL ?? journal?.title ?? itemKeyOf(item);
}

/** storage 里的指标是"已保存"的记录；和扫描窗口的处理保持一致。 */
function metricText(metrics: readonly JournalMetric[], template?: string | null): Pick<ColumnValues, 'top' | 'quartile' | 'impactFactor'> {
  const state = { status: 'success' as const, error: null, note: null };
  const top = renderTopFromMetrics(metrics, state);
  const quartile = renderQuartileCell(metrics, state, template);
  const impact = renderImpactFactorCell(metrics, state);
  return {
    top: top.tone === 'value' ? top.text : '',
    quartile: quartile.tone === 'value' ? quartile.text : '',
    impactFactor: impact.tone === 'value' ? impact.text : '',
  };
}

export function createItemTreeColumns(options: ItemTreeColumnOptions): ItemTreeColumnHandle {
  const cache = new Map<string, CacheEntry>();
  const registered: string[] = [];
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const scheduleRefresh = (): void => {
    if (disposed || refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      repaintRows();
    }, 300);
  };

  /**
   * 只重画条目列表，不重新载入列表。
   *
   * **不能**用 `ItemTreeManager.refreshColumns()`：它经 notifier 的 `itemtree/refresh`
   * 进入 `ItemTree#refreshAndMaintainSelection()`，会重新查询整份列表并"恢复选中"——
   * 恢复选中会把滚动位置拉回选中的条目，于是用户往下滚时列表就反复弹回去。
   *
   * 这里改成清掉行缓存（让单元格重新取数，取到的是本文件缓存的值）再 `tree.invalidate()`
   * 重画可见行：选中、滚动位置、排序都不动。
   */
  const repaintRows = (): void => {
    const windows = options.zotero.getMainWindows?.() ?? [];
    let repainted = false;
    for (const win of windows) {
      const view = win.ZoteroPane?.itemsView;
      if (!view?.tree?.invalidate) continue;
      try {
        view.invalidateRowCache?.(true);
        view.tree.invalidate();
        repainted = true;
      } catch (error) {
        options.logger.warn('重画条目列表失败', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    // 拿不到列表视图时不必回退到 refreshColumns：那会用滚动弹回去换一次刷新，不如等下次自然重画。
    if (!repainted) options.logger.warn('没有可用的条目列表视图，跳过本次列重画');
  };

  async function loadValues(item: ItemRef): Promise<ColumnValues> {
    const ctx = options.createContext(`item-columns-${itemKeyOf(item)}`);
    const values: ColumnValues = { ...EMPTY_VALUES };
    const services = options.services;

    try {
      const affiliation = services.storage.affiliations
        ? await services.storage.affiliations.readAffiliation(item, ctx)
        : null;
      const records =
        affiliation && (affiliation.status === 'success' || affiliation.status === 'partial')
          ? (affiliation.value?.institutions ?? [])
          : [];
      const country = renderCountryCell(records, affiliation?.value?.countries ?? []);
      const institution = renderInstitutionCell(records);
      values.country = country.tone === 'value' ? country.text : '';
      values.institution = institution.tone === 'value' ? institution.text : '';
    } catch {
      // 读不到就留空
    }

    try {
      const notes = await services.storage.readNotes(item, ctx);
      if ((notes.status === 'success' || notes.status === 'partial') && notes.value) {
        const variants = normalizeNoteVariants(notes.value.variants);
        const latest = variants[variants.length - 1];
        const cell = renderNoteCell(variants.length, latest?.note?.oneLine ?? latest?.note?.problem ?? null);
        values.note = cell.tone === 'value' ? (latest?.note?.oneLine ?? latest?.note?.problem ?? '有') : '';
      }
    } catch {
      // 同上
    }
    // 自己没生成过简记时继承 `extra` 的 `remark:` 行（其他插件写的那一行）。
    if (!values.note) {
      values.note = (await inheritRemark(services.storage.extra, item, ctx)) ?? '';
    }

    try {
      const metricsStore = services.storage.metrics;
      if (metricsStore) {
        const journal = await services.identity.resolveJournal(item, ctx);
        const key = journalKeyOf(journal.value ?? null, item);
        const saved = await metricsStore.readMetrics(key, ctx);
        if (saved.status === 'success' && saved.value) {
          const settings = await services.settings.readModule('metrics').catch(() => null);
          Object.assign(values, metricText(saved.value, settings?.fields.find(field => field.field === 'partition')?.template));
        }
      }
    } catch {
      // 同上
    }

    try {
      const identity = await services.storage.resolveIdentity(item, ctx);
      if (identity.value) {
        if(services.storage.readCitationSummary){
          const [citing,referenced]=await Promise.all([services.storage.readCitationSummary(identity.value,'citations',ctx),services.storage.readCitationSummary(identity.value,'references',ctx)]);
          values.citing=citing.value?.count==null?'':`${citing.value.count}${citing.value.count>0&&citing.value.pending?'+':''}`;
          values.referenced=referenced.value?.count==null?'':`${referenced.value.count}${referenced.value.count>0&&typeof referenced.value.referenceOrderConfirmed==='boolean'?(referenced.value.referenceOrderConfirmed?REFERENCE_ORDER_ICONS.confirmed:REFERENCE_ORDER_ICONS.unconfirmed):''}${referenced.value.count>0&&referenced.value.pending?'+':''}`;
        }else{
        const [citing, referenced] = await Promise.all([
          services.storage.readCitationGraph(identity.value, 'citations', ctx),
          services.storage.readCitationGraph(identity.value, 'references', ctx),
        ]);
        const count = (result: { status: string; value: StoredCitationGraph | null }): string => {
          const value = ['success', 'partial'].includes(result.status) && result.value ? citationRecord(result.value).count : null;
          return value === null ? '' : String(value);
        };
        values.citing = count(citing);
        values.referenced = count(referenced);
        }
      }
    } catch {
      // 同上
    }

    return values;
  }

  /** 待加载的条目（去重）：只有插件真正写过数据、或新建条目时才会进队。 */
  const pending = new Map<string, ItemRef>();
  let drainTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * 按批加载待刷新条目的列值。
   *
   * 每批只读 4 条并让出一次事件循环，避免一次性读几百条记录。
   */
  const drain = (): void => {
    drainTimer = null;
    if (disposed) return;
    const batch = [...pending.values()].slice(0, 4);
    for (const item of batch) pending.delete(itemKeyOf(item));
    void (async () => {
      let changed = false;
      for (const item of batch) {
        const key = itemKeyOf(item);
        try {
          const values = await loadValues(item);
          cache.set(key, { values, loadedAt: Date.now(), loading: false });
          changed = true;
        } catch {
          // 读不到就留空，不重试
        }
      }
      if (changed) scheduleRefresh();
      if (pending.size) queueDrain();
    })();
  };

  const queueDrain = (): void => {
    if (disposed || drainTimer) return;
    // 0ms 只是让出当前渲染：同一行的多个单元格会在同一轮里一起入队，天然去重。
    drainTimer = setTimeout(drain, 0);
  };

  const enqueue = (item: ItemRef): void => {
    pending.set(itemKeyOf(item), item);
    queueDrain();
  };

  return {
    register() {
      const manager = options.zotero.ItemTreeManager;
      if (!manager?.registerColumn) {
        options.logger.warn('当前 Zotero 无 ItemTreeManager API，跳过条目列注册');
        return false;
      }
      for (const column of COLUMN_DEFINITIONS) {
        try {
          // 注意：Zotero 的列定义里 `width` 必须是字符串，且 `dataKey` 会被加上插件前缀后
          // 才传给 dataProvider（返回值也是前缀后的键），所以这里不再比较 dataKey。
          const registeredKey = manager.registerColumn({
            dataKey: column.dataKey,
            label: column.label,
            pluginID: options.pluginID,
            enabledTreeIDs: ['main'],
            showInColumnPicker: true,
            // 先落进内置的「更多列」子菜单（可靠），再尝试搬到「列（Paper Enricher）」。
            columnPickerSubMenu: true,
            width: String(column.width),
            /**
             * 让用户拖出来的列宽被 Zotero 记住。
             *
             * Zotero 只在 `zoteroPersist` 含 `width` 时才把列宽写进列偏好
             * （`virtualized-table.js` 的 `_getColumnPrefsToPersist`）；内置列都这么声明。
             * 插件列不声明时，点表头排序会触发 `_storeColumnPrefs()` → 列缓存作废 →
             * `_getColumns()` 按上面的默认 `width` 重建，用户刚拖好的宽度就被重置。
             */
            zoteroPersist: ['width', 'hidden', 'sortDirection'],
            dataProvider: (item: RuntimeItem) => {
              if (typeof item?.isRegularItem === 'function' && !item.isRegularItem()) return '';
              if (typeof item?.key !== 'string' || typeof item?.libraryID !== 'number') return '';
              // 关键词列直接读条目上的作者关键词标签（`pe/kw:`）：标签已在内存里，
              // 不需要任何记录读取，也不用等后台加载。
              if (column.key === 'keywords') return authorKeywordTags(item);
              // 纯读缓存：dataProvider 必须同步返回，读不到就返回空并排队。
              // 只有真正被渲染出来的行才会走到这里，所以「按需计算」等价于「只看可见行」。
              const ref = { libraryId: item.libraryID, itemKey: item.key };
              const cached = cache.get(itemKeyOf(ref));
              if (!cached) enqueue(ref);
              return cached?.values[column.key] ?? '';
            },
          });
          if (typeof registeredKey === 'string' && registeredKey) {
            registered.push(registeredKey);
          } else {
            options.logger.warn('条目列注册被 Zotero 拒绝', { dataKey: column.dataKey });
          }
        } catch (error) {
          options.logger.warn('条目列注册失败', {
            dataKey: column.dataKey,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return registered.length > 0;
    },
    unregister() {
      disposed = true;
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      if (drainTimer) {
        clearTimeout(drainTimer);
        drainTimer = null;
      }
      pending.clear();
      cache.clear();
      const manager = options.zotero.ItemTreeManager;
      for (const dataKey of registered) {
        try {
          // 用注册时返回的前缀键注销，符合 Zotero 的 ItemTreeManager 语义。
          manager?.unregisterColumn?.(dataKey);
        } catch {
          // 停止阶段忽略
        }
      }
      registered.length = 0;
      // unregisterColumn 自己会通知列表重载；这里不再额外 refreshColumns（那会多一次滚动复位）。
    },
    refresh() {
      scheduleRefresh();
    },
    invalidate(items) {
      if (!items?.length) {
        // 不知道哪些条目：只清缓存，不发起读取。
        cache.clear();
        scheduleRefresh();
        return;
      }
      // 插件写过数据的条目：按批重算这一批就够了。
      for (const item of items) enqueue(item);
    },
    /**
     * 把本插件的所有列收进「列（Paper Enricher）」子菜单，和 Zotero 自带的「更多列」同级。
     *
     * 依赖三件事（都已按 Zotero 10 的源码核对）：
     * 1. 列注册用 `columnPickerSubMenu: true`，Zotero 会把它们放进「更多列」——搬不动时的安全兜底；
     * 2. 列选择器每次 `popupshowing` 会 `replaceChildren()` 重建，所以必须在重建**之后**动手；
     *    这里用 MutationObserver 监听重建（微任务内触发，早于绘制，不会闪）；
     * 3. 列下标来自 `ItemTree#getColumns()`（这版没有 `_getColumns`）。
     *
     * 只搬运已有的 `menuitem`（它们自带正确的命令处理器），不重建菜单项逻辑。
     */
    attachWindow(window) {
      const doc = window.document;
      const win = window as unknown as {
        setTimeout?(handler: () => void, timeout?: number): unknown;
        clearTimeout?(handle: unknown): void;
        ZoteroPane?: { itemsView?: Record<string, unknown> };
        MutationObserver?: new (callback: () => void) => {
          observe(target: unknown, options: { childList: boolean; subtree: boolean }): void;
          disconnect(): void;
        };
      };

      const observers: Array<{ disconnect(): void }> = [];
      const observedPopups = new Set<RuntimeXulElement>();
      const timers: unknown[] = [];
      let disposed = false;
      /** 诊断日志的串行队列（必须在任何 logDiagnostic 调用之前初始化）。 */
      let logChain: Promise<void> = Promise.resolve();

      const iconUrl = `${options.iconBase ?? 'chrome://paper-enricher/'}content/icons/pe-16.png`;

      /** Zotero 的列选择器：视图 → 列，`#column-picker-submenu` 里的匿名 menupopup。 */
      function pickerPopups(): RuntimeXulElement[] {
        const found: RuntimeXulElement[] = [];
        // 右键表头创建的弹层每次关闭即销毁，不属于菜单栏的 submenu。
        const contextPopup = doc.getElementById('zotero-column-picker');
        if (contextPopup) found.push(contextPopup);
        const menus = doc.querySelectorAll?.('menu#column-picker-submenu') ?? [];
        for (const menu of menus) {
          const popup = menu.querySelector?.('menupopup');
          if (popup) found.push(popup);
        }
        return found;
      }

      function findChild(root: RuntimeXulElement, tag: string, anonidSuffix: string): RuntimeXulElement | null {
        for (const child of root.querySelectorAll?.(tag) ?? []) {
          const anonid = child.getAttribute?.('anonid') ?? '';
          if (anonid.endsWith(anonidSuffix)) return child;
        }
        return null;
      }

      /** 本插件列的 dataKey（已带插件前缀）→ 在 `getColumns()` 里的下标。 */
      function ourColumnIndexes(): Map<number, string> {
        const tree = win.ZoteroPane?.itemsView;
        const getter = (tree?.getColumns ?? tree?._getColumns) as
          | (() => Array<Record<string, unknown>>)
          | undefined;
        const columns = typeof getter === 'function' ? getter.call(tree) : [];
        const map = new Map<number, string>();
        columns.forEach((column, index) => {
          if (column && column.pluginID === options.pluginID) {
            map.set(index, String(column.dataKey ?? ''));
          }
        });
        return map;
      }

      function decorate(popup: RuntimeXulElement): void {
        if (disposed) return;
        if (findChild(popup, 'menu', 'pe-column-picker-menu')) return;
        const moreMenu = findChild(popup, 'menu', '-more-menu');

        const indexes = ourColumnIndexes();
        // 在整个弹层里找本插件的菜单项（不限定「更多列」：Zotero 版本差异时也能分组）。
        const moving: RuntimeXulElement[] = [];
        for (const item of popup.querySelectorAll?.('menuitem') ?? []) {
          // 排序与移动列菜单也有 colindex，只搬原生列显隐复选项。
          if (item.getAttribute?.('type') !== 'checkbox') continue;
          const raw = item.getAttribute?.('colindex');
          if (!raw) continue;
          const index = Number.parseInt(raw, 10);
          if (!Number.isFinite(index) || !indexes.has(index)) continue;
          moving.push(item);
        }
        // 下标不可核实时保留 Zotero 原菜单，避免误搬其他插件的同名列。
        logDiagnostic(
          `装饰：列下标 ${indexes.size} 个，命中菜单项 ${moving.length} 个，更多列=${moreMenu ? '有' : '无'}`,
        );
        if (!moving.length || !doc.createXULElement) return;

        const menu = doc.createXULElement('menu');
        menu.setAttribute('label', PICKER_SUBMENU_LABEL);
        menu.setAttribute('anonid', 'pe-column-picker-menu');
        menu.setAttribute('class', 'menu-iconic');
        menu.setAttribute('image', iconUrl);
        menu.setAttribute('style', `list-style-image:url("${iconUrl}")`);
        const submenu = doc.createXULElement('menupopup');
        submenu.setAttribute('anonid', 'pe-column-picker-menu-popup');
        menu.appendChild(submenu);
        for (const item of moving) submenu.appendChild(item);

        if (moreMenu?.parentNode?.insertBefore) {
          moreMenu.parentNode.insertBefore(menu, moreMenu);
        } else {
          (popup as unknown as { appendChild?(child: RuntimeXulElement): void }).appendChild?.(menu);
        }
        logDiagnostic(`已把 ${moving.length} 个列移到「${PICKER_SUBMENU_LABEL}」`);
      }

      /** 给每个列选择器弹层挂一次 MutationObserver：Zotero 重建后立即补上子菜单。 */
      const watch = (): boolean => {
        const popups = pickerPopups();
        for (const popup of popups) decorate(popup);
        if (!popups.length) return false;
        const Observer = win.MutationObserver;
        if (!Observer) return true;
        // 临时右键弹层无需长期观察；popupshowing 时内容已由 Zotero 构建完毕。
        for (const popup of popups) {
          if (popup === doc.getElementById('zotero-column-picker') || observedPopups.has(popup)) continue;
          const observer = new Observer(() => {
            try {
              decorate(popup);
            } catch (error) {
              logDiagnostic(`重建后装饰失败：${error instanceof Error ? error.message : String(error)}`);
            }
          });
          observer.observe(popup, { childList: true, subtree: false });
          observers.push(observer);
          observedPopups.add(popup);
        }
        return true;
      };

      // 菜单栏可能在窗口加载后才建好：先试一次，失败就退避重试几次。
      logDiagnostic('开始挂载列选择器监听');
      let found = false;
      try {
        found = watch();
      } catch (error) {
        logDiagnostic(`首次挂载失败：${error instanceof Error ? error.message : String(error)}`);
      }
      if (!found) {
        logDiagnostic('暂未找到列选择器，稍后重试');
        for (const delay of [300, 1200, 3000]) {
          timers.push(
            win.setTimeout?.(() => {
              if (disposed) return;
              try {
                if (watch()) logDiagnostic('列选择器已挂上监听');
              } catch (error) {
                logDiagnostic(`重试挂载失败：${error instanceof Error ? error.message : String(error)}`);
              }
            }, delay),
          );
        }
      } else {
        logDiagnostic('列选择器已挂上监听');
      }

      // 双保险：popupshowing 冒泡时再补一次（此时 Zotero 已重建内容）。
      const handler = (): void => {
        if (disposed) return;
        watch();
      };
      doc.addEventListener?.('popupshowing', handler, false);
      doc.addEventListener?.('popupshown', handler, false);

      /** 诊断：把关键信息写进数据目录，方便真机排障（不含文库内容）。 */
      function logDiagnostic(message: string): void {
        const zotero = options.zotero;
        const dir = zotero.DataDirectory?.dir;
        if (!dir || !zotero.File?.putContentsAsync) return;
        const separator = dir.includes('\\') ? '\\' : '/';
        const path = `${dir}${separator}paper-enricher${separator}column-picker.log`;
        const line = `${new Date().toISOString()} ${message}\n`;
        // 串行写入：并发读-改-写会互相覆盖，导致日志只剩最后一行。
        logChain = logChain.then(async () => {
          let previous = '';
          try {
            previous = (await zotero.File?.getContentsAsync?.(path)) ?? '';
          } catch {
            previous = '';
          }
          const lines = `${previous}${line}`.split('\n').filter(Boolean).slice(-60);
          try {
            await zotero.File?.putContentsAsync?.(path, `${lines.join('\n')}\n`);
          } catch {
            // 写不了日志不影响功能
          }
        });
      }

      return () => {
        disposed = true;
        for (const observer of observers) observer.disconnect();
        for (const timer of timers) win.clearTimeout?.(timer);
        doc.removeEventListener?.('popupshowing', handler, false);
        doc.removeEventListener?.('popupshown', handler, false);
      };
    },
  };
}
