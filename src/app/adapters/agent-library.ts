import type { ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import { createProvenance } from '../../contracts/provenance.js';
import { failed, succeeded, type ProviderResult } from '../../contracts/results.js';
import type {
  AgentItemMissing,
  AgentLibraryEntry,
  AgentLibraryPort,
  AgentLibraryQuery,
  AgentSelectionResult,
} from '../../agent/index.js';
import { createProviderError } from '../../contracts/errors.js';
import type { RuntimeItem, RuntimeZotero } from '../runtime.js';

export interface AgentLibraryPortOptions {
  zotero: RuntimeZotero;
  /** 默认文库（用户库）；选择为空时用于快照的 libraryId。 */
  defaultLibraryId?: number;
  /** 单次全库扫描上限，避免检索时长时间占用主线程。 */
  maxScanItems?: number;
}

interface PlaceholderTagSource {
  getTags(): Array<{ tag: string }>;
}

const PLACEHOLDER_TAG = 'pe/placeholder';

/** 与 13 的 `NON_BIBLIOGRAPHIC_ITEM_TYPES` 对齐：这些类型不进检索结果。 */
const NON_BIBLIOGRAPHIC_ITEM_TYPES: readonly string[] = [
  'note',
  'attachment',
  'annotation',
  'webpage',
  'snapshot',
];

function provenance(ctx: JobContext, note: string | null) {
  return createProvenance({
    provider: 'zotero',
    sourceUrl: null,
    fetchedAt: ctx.now(),
    schemaVersion: '1.0.0',
    method: 'library-scan',
    note,
  });
}

function isFeedLibrary(zotero: RuntimeZotero, libraryId: number): boolean {
  const library = zotero.Libraries?.get(libraryId);
  if (!library) return false;
  return (library as { libraryType?: string }).libraryType === 'feed';
}

/**
 * 只读文库端口。
 *
 * 关键约束（13 的 HANDOFF §7.8）：`listSelection` 必须返回**原始**条目，
 * 包括笔记/附件/网页等非文献；把它们提前过滤掉会让 `ignoredCount` 失真。
 * 文献过滤由 13 的 `filterBibliographicEntries` 负责。
 *
 * `missing.fulltext` 以"存在带本地文件的 PDF 附件"为已具备，而不是只看附件记录。
 */
export function createAgentLibraryPort(options: AgentLibraryPortOptions): AgentLibraryPort {
  const zotero = options.zotero;
  const itemsApi = zotero.Items;
  if (!itemsApi) throw new Error('Zotero.Items 不可用');
  const maxScan = Math.max(1, options.maxScanItems ?? 5000);

  const itemById = async (id: number): Promise<RuntimeItem | null> => {
    const ready = await itemsApi.getAsync(id);
    const list = Array.isArray(ready) ? ready : [ready];
    return list[0] ?? null;
  };

  /** 旧版运行时/测试替身可能没有类型判定方法，缺失时按文献处理。 */
  const isBibliographicItem = (item: RuntimeItem): boolean => {
    const probe = item as Partial<RuntimeItem>;
    if (typeof probe.isRegularItem === 'function' && !probe.isRegularItem()) return false;
    if (typeof probe.isAttachment === 'function' && probe.isAttachment()) return false;
    return true;
  };

  /** 检索结果只保留 13 后续不会丢弃的条目，避免整页被过滤成空。 */
  const isSearchableItem = (item: RuntimeItem): boolean =>
    isBibliographicItem(item) && !NON_BIBLIOGRAPHIC_ITEM_TYPES.includes(item.itemType);

  /**
   * 附件/笔记条目调用 `getAttachments()` 会抛 `getAttachments() cannot be called on
   * attachment items`，所以非文献条目直接视为"无本地 PDF"，同时兜底捕获异常。
   */
  const hasLocalPdf = async (item: RuntimeItem): Promise<boolean> => {
    if (!isBibliographicItem(item)) return false;
    let attachmentIds: number[] = [];
    try {
      attachmentIds = item.getAttachments();
    } catch {
      return false;
    }
    for (const id of attachmentIds) {
      const attachment = await itemById(id);
      if (!attachment || attachment.deleted) continue;
      if ((attachment.attachmentContentType ?? '').toLowerCase() !== 'application/pdf') continue;
      try {
        if (await attachment.fileExists()) return true;
      } catch {
        continue;
      }
    }
    return false;
  };

  /** 非文献条目可能没有 title/DOI 字段，读字段失败时按空值处理。 */
  const readField = (item: RuntimeItem, field: string): string => {
    try {
      return item.getField(field) ?? '';
    } catch {
      return '';
    }
  };

  const toEntry = async (item: RuntimeItem): Promise<AgentLibraryEntry> => {
    const collections: Array<{ libraryId: number; collectionKey: string }> = [];
    for (const id of item.getCollections()) {
      const collection = zotero.Collections?.get(id);
      if (collection) collections.push({ libraryId: collection.libraryID, collectionKey: collection.key });
    }
    const parentItemKey = item.parentItemID
      ? ((await itemById(item.parentItemID))?.key ?? null)
      : null;
    const tags = (item as unknown as PlaceholderTagSource).getTags().map((tag) => tag.tag);
    const missing: AgentItemMissing = {
      abstract: !readField(item, 'abstractNote').trim(),
      fulltext: !(await hasLocalPdf(item)),
    };
    return {
      item: { libraryId: item.libraryID, itemKey: item.key },
      itemType: item.itemType,
      title: readField(item, 'title').trim() || null,
      doi: readField(item, 'DOI').trim() || null,
      deleted: item.deleted === true,
      parentItemKey,
      feed: isFeedLibrary(zotero, item.libraryID),
      placeholder: tags.includes(PLACEHOLDER_TAG),
      collections,
      missing,
    };
  };

  const matchesText = (item: RuntimeItem, text: string): boolean => {
    const needle = text.trim().toLowerCase();
    if (!needle) return true;
    for (const field of ['title', 'DOI', 'abstractNote', 'extra']) {
      if (item.getField(field).toLowerCase().includes(needle)) return true;
    }
    return false;
  };

  const matchesMissing = (entry: AgentLibraryEntry, missingField: string | null): boolean => {
    if (!missingField) return true;
    if (missingField === 'abstract') return entry.missing.abstract;
    if (missingField === 'fulltext') return entry.missing.fulltext;
    return true;
  };

  const libraryItems = async (libraryId: number, collectionKey: string | null): Promise<RuntimeItem[]> => {
    if (collectionKey) {
      const collection = await zotero.Collections?.getByLibraryAndKeyAsync(libraryId, collectionKey);
      if (!collection) return [];
      const ids = await collection.getChildItems(true, false);
      const items: RuntimeItem[] = [];
      for (const id of ids) {
        const item = await itemById(id);
        if (item) items.push(item);
      }
      return items;
    }
    // onlyTopLevel=true：附件/笔记等子条目不是文献，且对它们调用 getAttachments() 会抛错。
    const ids = (await itemsApi.getAll?.(libraryId, true, false, true)) ?? [];
    const items: RuntimeItem[] = [];
    for (const id of ids.slice(0, maxScan)) {
      const item = await itemById(id);
      if (item) items.push(item);
    }
    return items;
  };

  return {
    async listSelection(ctx): Promise<ProviderResult<AgentSelectionResult>> {
      const window = zotero.getMainWindow?.() ?? null;
      const selected = window?.ZoteroPane?.getSelectedItems?.() ?? [];
      if (!selected.length) {
        return failed(
          createProviderError({ message: '当前没有选中条目', provider: 'zotero' }),
        );
      }
      const entries: AgentLibraryEntry[] = [];
      for (const item of selected) entries.push(await toEntry(item));
      const libraryId = entries[0]?.item.libraryId ?? options.defaultLibraryId ?? 1;
      return succeeded(
        {
          libraryId,
          entries,
          selectionVersion: `sel-${entries.map((entry) => entry.item.itemKey).sort().join('-')}`,
        },
        provenance(ctx, '当前选择（原始条目，含非文献）'),
      );
    },

    async search(query: AgentLibraryQuery, ctx): Promise<ProviderResult<AgentLibraryEntry[]>> {
      const libraryId = query.collection?.libraryId ?? options.defaultLibraryId ?? 1;
      const collectionKey = query.collection?.collectionKey ?? null;
      const items = await libraryItems(libraryId, collectionKey);
      const text = query.text ?? '';
      const filtered: AgentLibraryEntry[] = [];
      for (const item of items) {
        // 检索页只包含文献条目：13 会在拿到结果后再过滤，若把非文献条目算进分页，
        // 整页被过滤掉时就表现为"库里有条目但检索结果为空"。
        if (!isSearchableItem(item)) continue;
        if (!matchesText(item, text)) continue;
        const entry = await toEntry(item);
        if (!matchesMissing(entry, query.missingField)) continue;
        filtered.push(entry);
      }
      filtered.sort((left, right) => {
        const titleDiff = (left.title ?? '').localeCompare(right.title ?? '');
        if (titleDiff !== 0) return titleDiff;
        return left.item.itemKey.localeCompare(right.item.itemKey);
      });
      const start = Math.max(0, Math.trunc(query.offset));
      const limit = Math.max(0, Math.trunc(query.limit));
      const page = filtered.slice(start, start + limit);
      return succeeded(page, provenance(ctx, `文库检索（扫描 ${items.length} 条，命中 ${filtered.length} 条）`));
    },

    async get(refs, ctx): Promise<ProviderResult<AgentLibraryEntry[]>> {
      const entries: AgentLibraryEntry[] = [];
      for (const ref of refs) {
        const item = await itemsApi.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
        if (!item) continue;
        entries.push(await toEntry(item));
      }
      return succeeded(entries, provenance(ctx, '按标识读取条目'));
    },
  };
}

/** 便于测试：把 `ItemRef` 转成可读键。 */
export function agentItemKey(ref: ItemRef): string {
  return `${ref.libraryId}/${ref.itemKey}`;
}
