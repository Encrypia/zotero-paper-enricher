/**
 * 「全文待合并」做成插件专属的**虚拟收藏夹（保存的检索）**，类似 Zotero 的「未分类条目」：
 * 不占普通收藏夹层级，条目一旦满足条件就自动出现、条件不满足就自动消失。
 *
 * 判定条件：标签 `pe/待合并PDF`（导入临时 PDF 时打上）。
 */
export const STAGING_TAG = 'pe/待合并PDF';
export const STAGING_SEARCH_NAME = '全文待合并';

interface SearchLike {
  id?: number;
  libraryID?: number;
  name?: string;
  saveTx?(): Promise<unknown>;
  save?(): Promise<unknown>;
  addCondition?(condition: string, operator: string, value: unknown): void;
  setName?(name: string): void;
}

interface StagingApi {
  Searches?: {
    getByLibrary?(libraryId: number): SearchLike[] | Promise<SearchLike[]>;
    getByLibraryAndKeyAsync?(libraryId: number, key: string): Promise<SearchLike | null>;
  };
  Search?: new (libraryId?: number) => SearchLike;
}

/** 从已有保存检索里找出同名的那一个（导出给测试）。 */
export function findStagingSearch(searches: readonly SearchLike[] | undefined): SearchLike | null {
  for (const search of searches ?? []) {
    if (String(search?.name ?? '').trim() === STAGING_SEARCH_NAME) return search;
  }
  return null;
}

/**
 * 确保「全文待合并」保存检索存在；已在则返回其 id。
 * 返回 null 表示当前 Zotero 不支持（不阻断导入）。
 */
export interface StagingSearchResult {
  id: number | null;
  /** 失败原因（成功为空串），写入 Zotero 调试输出便于定位。 */
  error: string;
}

export async function ensureStagingSearchDetailed(
  zotero: unknown,
  libraryId: number,
): Promise<StagingSearchResult> {
  const api = zotero as StagingApi;
  try {
    const existing = findStagingSearch(await api.Searches?.getByLibrary?.(libraryId));
    if (existing) return { id: typeof existing.id === 'number' ? existing.id : null, error: '' };

    const Ctor = api.Search;
    if (!Ctor) return { id: null, error: 'Zotero.Search 构造器不可用' };
    const search = new Ctor();
    try {
      (search as { libraryID?: number }).libraryID = libraryId;
    } catch {
      // 某些版本构造时已绑定文库。
    }
    search.setName?.(STAGING_SEARCH_NAME);
    search.addCondition?.('tag', 'is', STAGING_TAG);
    if (search.saveTx) await search.saveTx();
    else if (search.save) await search.save();
    if (typeof search.id !== 'number') return { id: null, error: '保存检索后没有返回 id' };
    return { id: search.id, error: '' };
  } catch (error) {
    return { id: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 兼容旧调用：只返回 id。 */
export async function ensureStagingSearch(zotero: unknown, libraryId: number): Promise<number | null> {
  return (await ensureStagingSearchDetailed(zotero, libraryId)).id;
}

/** 兜底：保存检索不可用时，创建普通收藏夹并返回 id。 */
export async function ensureStagingCollectionFallback(zotero: unknown, libraryId: number): Promise<number | null> {
  try {
    const api = zotero as {
      Collections?: {
        getByLibrary?(libraryId: number, recursive?: boolean): Promise<Array<{ id: number; name?: string }>> | Array<{ id: number; name?: string }>;
      };
      Collection?: new () => { libraryID?: number; name?: string; id?: number; saveTx?(): Promise<unknown>; save?(): Promise<unknown> };
    };
    const existing = (await api.Collections?.getByLibrary?.(libraryId, true)) ?? [];
    for (const collection of existing) {
      if (String(collection.name ?? '').trim() === STAGING_SEARCH_NAME) return collection.id;
    }
    const Ctor = api.Collection;
    if (!Ctor) return null;
    const created = new Ctor();
    created.libraryID = libraryId;
    created.name = STAGING_SEARCH_NAME;
    if (created.saveTx) await created.saveTx();
    else if (created.save) await created.save();
    return typeof created.id === 'number' ? created.id : null;
  } catch {
    return null;
  }
}

/** 给导入的临时 PDF 打上待合并标签。 */
export async function markStagingItem(item: unknown): Promise<boolean> {
  try {
    const target = item as { addTag?(tag: string): boolean; saveTx?(): Promise<unknown>; save?(): Promise<unknown> };
    if (!target.addTag?.(STAGING_TAG)) return false;
    if (target.saveTx) await target.saveTx();
    else if (target.save) await target.save();
    return true;
  } catch {
    return false;
  }
}

/** 合并成功后清除条目上的「待合并」标签（幂等）。 */
export async function clearStagingItem(item: unknown): Promise<boolean> {
  try {
    const target = item as {
      getTags?(): Array<{ tag?: string }>;
      removeTag?(tag: string): boolean;
      saveTx?(): Promise<unknown>;
      save?(): Promise<unknown>;
    };
    const has = (target.getTags?.() ?? []).some((tag) => String(tag?.tag ?? '').trim() === STAGING_TAG);
    if (!has || !target.removeTag?.(STAGING_TAG)) return false;
    if (target.saveTx) await target.saveTx();
    else if (target.save) await target.save();
    return true;
  } catch {
    return false;
  }
}

/**
 * 判定一条「待合并」记录是否应当移出：已挂到父条目（合并完成），
 * 或本地文件已经不在了（打不开的死记录）。
 */
async function shouldLeaveStaging(item: unknown): Promise<boolean> {
  const target = item as
    | {
        parentItemID?: number | null;
        getTags?(): Array<{ tag?: string }>;
        fileExists?(): Promise<boolean>;
      }
    | null;
  if (!target) return false;
  const hasTag = (target.getTags?.() ?? []).some((tag) => String(tag?.tag ?? '').trim() === STAGING_TAG);
  if (!hasTag) return false;
  if (target.parentItemID) return true;
  // 文件丢失的独立 PDF 无法打开，留在「待合并」里没有意义。
  if (typeof target.fileExists === 'function') {
    try {
      if (!(await target.fileExists())) return true;
    } catch {
      // 读不到文件状态时按“不确定”处理，不误清。
    }
  }
  return false;
}

/**
 * 清理“已合并但标签残留”的条目：附件若已有父条目（parentItemID），
 * 说明它已被挂到某个文献下，就不再算待合并；文件已丢失的死记录也一并移出。
 */
export async function clearMergedStagingTags(zotero: unknown, libraryId = 1): Promise<number> {
  try {
    const api = zotero as {
      Searches?: { getByLibrary?(libraryId: number): Array<{ name?: string; search?(): Promise<number[]> }> | Promise<Array<{ name?: string; search?(): Promise<number[]> }>> };
      Items?: { getAsync?(id: number): Promise<unknown>; get?(id: number): unknown };
    };
    const searches = await api.Searches?.getByLibrary?.(libraryId);
    const staging = findStagingSearch(searches as Array<{ name?: string; id?: number }> | undefined) as
      | { search?(): Promise<number[]> }
      | null;
    const ids = (await staging?.search?.()) ?? [];
    const seen = new Set<number>();
    let cleared = 0;
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const item = ((await api.Items?.getAsync?.(id)) ?? api.Items?.get?.(id)) as
        | {
            parentItemID?: number;
            deleted?: boolean;
            getTags?(): Array<{ tag?: string }>;
            removeTag?(tag: string): boolean;
            saveTx?(): Promise<unknown>;
            save?(): Promise<unknown>;
          }
        | null;
      if (!item || item.deleted) continue;
      if (!(await shouldLeaveStaging(item))) continue;
      if (!item.removeTag?.(STAGING_TAG)) continue;
      if (item.saveTx) await item.saveTx();
      else if (item.save) await item.save();
      cleared += 1;
    }
    return cleared;
  } catch {
    return 0;
  }
}

/**
 * 合并即刻生效：监听条目修改，附件一旦有了父条目（或被删掉文件），
 * 立即去掉「待合并」标签，不必等整轮“查找全文”结束。
 */
export function createStagingMergeWatcher(zotero: unknown): () => void {
  try {
    const api = zotero as {
      Notifier?: {
        registerObserver?(observer: unknown, types: string[]): unknown;
        unregisterObserver?(observer: unknown): void;
      };
      Items?: { getAsync?(id: number): Promise<unknown>; get?(id: number): unknown };
    };
    if (!api.Notifier?.registerObserver) return () => {};
    const observer = {
      notify: async (_event: string, type: string, ids: number[]): Promise<void> => {
        if (type !== 'item') return;
        for (const id of ids) {
          try {
            const item = ((await api.Items?.getAsync?.(id)) ?? api.Items?.get?.(id)) as
              | {
                  deleted?: boolean;
                  parentItemID?: number;
                  getTags?(): Array<{ tag?: string }>;
                  removeTag?(tag: string): boolean;
                  saveTx?(): Promise<unknown>;
                  save?(): Promise<unknown>;
                }
              | null;
            if (!item || item.deleted) continue;
            if (!(await shouldLeaveStaging(item))) continue;
            if (!item.removeTag?.(STAGING_TAG)) continue;
            if (item.saveTx) await item.saveTx();
            else if (item.save) await item.save();
          } catch {
            // 单条失败不影响其它条目。
          }
        }
      },
    };
    api.Notifier.registerObserver(observer, ['item']);
    return () => {
      try {
        api.Notifier?.unregisterObserver?.(observer);
      } catch {
        // 注销失败无碍。
      }
    };
  } catch {
    return () => {};
  }
}
