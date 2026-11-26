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
export async function ensureStagingSearch(zotero: unknown, libraryId: number): Promise<number | null> {
  const api = zotero as StagingApi;
  try {
    const existing = findStagingSearch(await api.Searches?.getByLibrary?.(libraryId));
    if (existing) return typeof existing.id === 'number' ? existing.id : null;

    const Ctor = api.Search;
    if (!Ctor) return null;
    const search = new Ctor(libraryId);
    search.setName?.(STAGING_SEARCH_NAME);
    search.addCondition?.('tag', 'is', STAGING_TAG);
    if (search.saveTx) await search.saveTx();
    else if (search.save) await search.save();
    return typeof search.id === 'number' ? search.id : null;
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
