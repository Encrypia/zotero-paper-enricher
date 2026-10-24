import type { ItemRef, WorkIdentity } from '../contracts/identity.js';
import type { JobContext } from '../contracts/jobs.js';
import type { JobLogger } from '../contracts/logging.js';
import type { JournalMetric } from '../contracts/metrics.js';
import type { ServiceMap } from '../contracts/services.js';
import { normalizeNoteVariants } from '../contracts/storage.js';
import {
  renderCountryCell,
  renderInstitutionCell,
  renderImpactFactorCell,
  renderKeywordsCell,
  renderNoteCell,
  renderQuartileCell,
  renderTopFromMetrics,
} from '../ui/display.js';
import type {
  RuntimeItem,
  RuntimeMainWindow,
  RuntimeXulDocument,
  RuntimeXulElement,
  RuntimeZotero,
} from './runtime.js';

/**
 * 把插件的数据注册成 Zotero 条目列表的可选列。
 *
 * Zotero 的 `dataProvider` 必须是同步的，所以这里维护一个内存缓存：
 * - 命中缓存直接返回；
 * - 未命中时先返回空串，并在后台读取 storage（机构/简记/标签/已保存指标），
 *   完成后调用 `refreshColumns()` 让列表重画；
 * - 缓存按条目键失效，超过 TTL 后下一次取用时重新读取，写入后无需跨窗口通知。
 */
export interface ItemTreeColumnOptions {
  zotero: RuntimeZotero;
  services: ServiceMap;
  logger: JobLogger;
  pluginID: string;
  createContext: (jobId: string) => JobContext;
  /** 插件资源根（例如 `chrome://paper-enricher/`），用于列菜单图标。 */
  iconBase?: string;
  /** 缓存有效期；缺省 30 秒。 */
  ttlMs?: number;
}

export interface ItemTreeColumnHandle {
  /** 注册全部列；Zotero 没有该 API 时返回 false。 */
  register(): boolean;
  unregister(): void;
  /** 让这些条目（或全部）下次取用时重新读取。 */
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
  { key: 'quartile', dataKey: 'peQuartile', label: '期刊分区', width: 76 },
  { key: 'impactFactor', dataKey: 'peImpactFactor', label: 'IF', width: 56 },
  { key: 'note', dataKey: 'peNote', label: '简记', width: 160 },
  { key: 'keywords', dataKey: 'peKeywords', label: '标签', width: 160 },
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
function metricText(metrics: readonly JournalMetric[]): ColumnValues {
  const state = { status: 'success' as const, error: null, note: null };
  const top = renderTopFromMetrics(metrics, state);
  const quartile = renderQuartileCell(metrics, state);
  const impact = renderImpactFactorCell(metrics, state);
  return {
    ...EMPTY_VALUES,
    top: top.tone === 'value' ? top.text : '',
    quartile: quartile.tone === 'value' ? quartile.text : '',
    impactFactor: impact.tone === 'value' ? impact.text : '',
  };
}

export function createItemTreeColumns(options: ItemTreeColumnOptions): ItemTreeColumnHandle {
  const ttlMs = Math.max(1000, options.ttlMs ?? 30_000);
  const cache = new Map<string, CacheEntry>();
  const registered: string[] = [];
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const scheduleRefresh = (): void => {
    if (disposed || refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      try {
        options.zotero.ItemTreeManager?.refreshColumns?.();
      } catch (error) {
        options.logger.warn('刷新条目列失败', { error: error instanceof Error ? error.message : String(error) });
      }
    }, 300);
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
      const country = renderCountryCell(records);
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

    try {
      const keywordStore = services.storage.keywords;
      if (keywordStore) {
        const index = await keywordStore.readItemIndex(item, ctx);
        const terms = index.status === 'success' && index.value ? index.value.topics.map((term) => term.term) : [];
        const cell = renderKeywordsCell(terms);
        values.keywords = cell.tone === 'value' ? terms.join('、') : '';
      }
    } catch {
      // 同上
    }

    try {
      const metricsStore = services.storage.metrics;
      if (metricsStore) {
        const journal = await services.identity.resolveJournal(item, ctx);
        const key = journalKeyOf(journal.value ?? null, item);
        const saved = await metricsStore.readMetrics(key, ctx);
        if (saved.status === 'success' && saved.value) {
          Object.assign(values, metricText(saved.value));
        }
      }
    } catch {
      // 同上
    }

    try {
      const identity = await services.storage.resolveIdentity(item, ctx);
      if (identity.value) {
        const [citing, referenced] = await Promise.all([
          services.storage.readCitationGraph(identity.value, 'citations', ctx),
          services.storage.readCitationGraph(identity.value, 'references', ctx),
        ]);
        const count = (result: { status: string; value: { edges: unknown[] } | null }): string =>
          result.status === 'success' || result.status === 'partial' ? String(result.value?.edges.length ?? 0) : '';
        values.citing = count(citing);
        values.referenced = count(referenced);
      }
    } catch {
      // 同上
    }

    return values;
  }

  function entryFor(item: ItemRef): CacheEntry {
    const key = itemKeyOf(item);
    const existing = cache.get(key);
    if (existing && Date.now() - existing.loadedAt < ttlMs) return existing;
    const entry: CacheEntry = existing ?? { values: { ...EMPTY_VALUES }, loadedAt: 0, loading: false };
    cache.set(key, entry);
    if (!entry.loading) {
      entry.loading = true;
      void loadValues(item)
        .then((values) => {
          const current = cache.get(key);
          if (current) {
            current.values = values;
            current.loadedAt = Date.now();
            current.loading = false;
          }
          scheduleRefresh();
        })
        .catch(() => {
          const current = cache.get(key);
          if (current) {
            current.loading = false;
            current.loadedAt = Date.now();
          }
        });
    }
    return entry;
  }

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
            dataProvider: (item: RuntimeItem) => {
              if (typeof item?.isRegularItem === 'function' && !item.isRegularItem()) return '';
              if (typeof item?.key !== 'string' || typeof item?.libraryID !== 'number') return '';
              const entry = entryFor({ libraryId: item.libraryID, itemKey: item.key });
              return entry.values[column.key] ?? '';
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
      try {
        manager?.refreshColumns?.();
      } catch {
        // 忽略
      }
    },
    invalidate(items) {
      if (!items?.length) {
        cache.clear();
      } else {
        for (const item of items) cache.delete(itemKeyOf(item));
      }
      scheduleRefresh();
    },
    /**
     * 列选择器是 Zotero 动态构建的（`ItemTree#buildColumnPickerMenu`），没有插件扩展点。
     * 列先靠 `columnPickerSubMenu` 落进内置的「更多列」，这里再尝试把它们搬进
     * 「列（Paper Enricher）」子菜单——搬不动时列仍在「更多列」里，不会散到根目录。
     *
     * 由于菜单在 `popupshowing` 里构建，执行顺序不确定，这里在 showing/shown 与下一帧各试一次。
     */
    attachWindow(window) {
      const doc = window.document;
      if (!doc.addEventListener) return () => undefined;
      const win = window as unknown as {
        setTimeout?(handler: () => void, timeout?: number): unknown;
        ZoteroPane?: { itemsView?: Record<string, unknown> };
      };

      const decorate = (target?: RuntimeXulElement | null): void => {
        try {
          const popups = target?.querySelectorAll ? [target] : collectColumnPickerPopups(doc);
          for (const popup of popups) decoratePicker(popup);
        } catch (error) {
          logDiagnostic(`装饰失败：${error instanceof Error ? error.message : String(error)}`);
        }
      };
      // Zotero 在 `popupshowing` 里重建列选择器内容（`replaceChildren()`），
      // 所以必须用冒泡阶段（Zotero 的处理器先跑）+ popupshown + 下一帧各补一次。
      const handler = (event: unknown): void => {
        const target = (event as { target?: RuntimeXulElement }).target ?? null;
        decorate(target);
        win.setTimeout?.(() => decorate(target), 0);
      };

      doc.addEventListener('popupshowing', handler, false);
      doc.addEventListener('popupshown', handler, false);

      /** 收集列选择器弹层：优先按 anonid 认，退化到"含更多列子菜单的 menupopup"。 */
      function collectColumnPickerPopups(target: RuntimeXulDocument): RuntimeXulElement[] {
        const found: RuntimeXulElement[] = [];
        const roots: RuntimeXulElement[] = [];
        const named = target.getElementById?.('zotero-column-picker');
        if (named) roots.push(named);
        const menus = target.querySelectorAll?.('menupopup') ?? [];
        roots.push(...menus);
        for (const root of roots) {
          const isPicker =
            root.getAttribute?.('id') === 'zotero-column-picker' ||
            Boolean(findMoreMenu(root)) ||
            Boolean(findOurMenu(root));
          if (isPicker && !found.includes(root)) found.push(root);
        }
        return found;
      }

      function findMoreMenu(root: RuntimeXulElement): RuntimeXulElement | null {
        const menus = root.querySelectorAll?.('menu') ?? [];
        for (const menu of menus) {
          const anonid = menu.getAttribute?.('anonid') ?? '';
          if (anonid.endsWith('-more-menu')) return menu;
        }
        return null;
      }

      function findOurMenu(root: RuntimeXulElement): RuntimeXulElement | null {
        const menus = root.querySelectorAll?.('menu') ?? [];
        for (const menu of menus) {
          if (menu.getAttribute?.('anonid') === 'pe-column-picker-menu') return menu;
        }
        return null;
      }

      /** 我们的列在 `_getColumns()` 里的下标；拿不到就返回空数组（不做猜测）。 */
      function ourColumnIndexes(): number[] {
        const tree = win.ZoteroPane?.itemsView;
        const getter = tree?._getColumns;
        const columns =
          typeof getter === 'function'
            ? (getter as () => Array<Record<string, unknown>>).call(tree)
            : ((tree?._columns as { options?: Array<Record<string, unknown>> } | undefined)?.options ?? []);
        const indexes: number[] = [];
        columns.forEach((column, index) => {
          if (column && column.pluginID === options.pluginID) indexes.push(index);
        });
        return indexes;
      }

      function decoratePicker(popup: RuntimeXulElement): void {
        const parentId =
          (popup.parentNode as unknown as { getAttribute?(name: string): string | null } | null)?.getAttribute?.('id') ??
          '';
        const moreMenu = findMoreMenu(popup);
        // 只处理列选择器；其它弹层（排序、移动列等）直接跳过，避免刷日志。
        if (parentId !== 'column-picker-submenu' && !moreMenu) return;
        if (findOurMenu(popup)) return;
        if (!moreMenu) {
          logDiagnostic(`列选择器里没有「更多列」子菜单（parent=${parentId}）`);
          return;
        }
        const indexes = ourColumnIndexes();
        const scope = moreMenu.querySelector?.('menupopup') ?? popup;
        const moving: RuntimeXulElement[] = [];
        if (indexes.length) {
          for (const index of indexes) {
            const item = scope.querySelector?.(`menuitem[colindex="${index}"]`);
            if (item) moving.push(item);
          }
        } else {
          // 拿不到列下标时的兜底：按列名匹配。同名列出现多次（别的插件也用了同一个名字）
          // 时一律不搬，避免把别人的列搬走。
          const labels = new Set(COLUMN_DEFINITIONS.map((column) => column.label));
          const candidates = (scope.querySelectorAll?.('menuitem') ?? []).filter((item) =>
            labels.has(item.getAttribute?.('label') ?? ''),
          );
          const counts = new Map<string, number>();
          for (const item of candidates) {
            const label = item.getAttribute?.('label') ?? '';
            counts.set(label, (counts.get(label) ?? 0) + 1);
          }
          for (const item of candidates) {
            const label = item.getAttribute?.('label') ?? '';
            if ((counts.get(label) ?? 0) === 1) moving.push(item);
          }
        }
        if (!moving.length) {
          logDiagnostic(`列选择器里没有找到本插件的列（indexes=${indexes.length}）`);
          return;
        }
        if (!doc.createXULElement) return;

        const menu = doc.createXULElement('menu');
        menu.setAttribute('label', PICKER_SUBMENU_LABEL);
        menu.setAttribute('anonid', 'pe-column-picker-menu');
        menu.setAttribute('class', 'menu-iconic');
        const iconUrl = `${options.iconBase ?? 'chrome://paper-enricher/'}content/icons/pe-16.png`;
        menu.setAttribute('image', iconUrl);
        menu.setAttribute('style', `list-style-image:url("${iconUrl}")`);
        const submenu = doc.createXULElement('menupopup');
        submenu.setAttribute('anonid', 'pe-column-picker-menu-popup');
        menu.appendChild(submenu);
        for (const item of moving) submenu.appendChild(item);

        const parent = moreMenu.parentNode;
        if (parent?.insertBefore) parent.insertBefore(menu, moreMenu);
        else (parent as unknown as { appendChild?(child: RuntimeXulElement): void } | null)?.appendChild?.(menu);
        logDiagnostic(`已把 ${moving.length} 个列移到「${PICKER_SUBMENU_LABEL}」`);
      }

      /** 诊断：把关键信息写进数据目录，方便真机排障（不含文库内容）。 */
      function logDiagnostic(message: string): void {
        const zotero = options.zotero;
        const dir = zotero.DataDirectory?.dir;
        if (!dir || !zotero.File?.putContentsAsync) return;
        const separator = dir.includes('\\') ? '\\' : '/';
        const path = `${dir}${separator}paper-enricher${separator}column-picker.log`;
        const line = `${new Date().toISOString()} ${message}\n`;
        void zotero.File.getContentsAsync?.(path)
          .then((previous) => {
            const lines = `${previous ?? ''}${line}`.split('\n').filter(Boolean).slice(-40);
            return zotero.File?.putContentsAsync?.(path, `${lines.join('\n')}\n`);
          })
          .catch(() => {
            void zotero.File?.putContentsAsync?.(path, line)?.catch(() => {});
          });
      }

      return () => {
        doc.removeEventListener?.('popupshowing', handler, false);
        doc.removeEventListener?.('popupshown', handler, false);
      };
    },
  };
}
