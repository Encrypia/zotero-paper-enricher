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
import type { RuntimeItem, RuntimeZotero } from './runtime.js';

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
  /** 缓存有效期；缺省 30 秒。 */
  ttlMs?: number;
}

export interface ItemTreeColumnHandle {
  /** 注册全部列；Zotero 没有该 API 时返回 false。 */
  register(): boolean;
  unregister(): void;
  /** 让这些条目（或全部）下次取用时重新读取。 */
  invalidate(items?: readonly ItemRef[]): void;
}

type ColumnKey = 'top' | 'country' | 'institution' | 'quartile' | 'impactFactor' | 'note' | 'keywords';

const COLUMN_DEFINITIONS: ReadonlyArray<{ key: ColumnKey; dataKey: string; label: string; width: number }> = [
  { key: 'top', dataKey: 'peTop', label: 'Top', width: 60 },
  { key: 'country', dataKey: 'peCountry', label: '国家', width: 110 },
  { key: 'institution', dataKey: 'peInstitution', label: '机构', width: 160 },
  { key: 'quartile', dataKey: 'peQuartile', label: '期刊分区', width: 80 },
  { key: 'impactFactor', dataKey: 'peImpactFactor', label: 'IF', width: 60 },
  { key: 'note', dataKey: 'peNote', label: '简记', width: 160 },
  { key: 'keywords', dataKey: 'peKeywords', label: '标签', width: 160 },
];

type ColumnValues = Record<ColumnKey, string>;

const EMPTY_VALUES: ColumnValues = {
  top: '',
  country: '',
  institution: '',
  quartile: '',
  impactFactor: '',
  note: '',
  keywords: '',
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
  };
}
