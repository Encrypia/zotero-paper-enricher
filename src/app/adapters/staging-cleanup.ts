/**
 * 一次性清理：把当前「全文待合并」虚拟收藏夹里的条目全部移出
 * （虚拟收藏夹按标签筛选，所以“移出”= 去掉 `pe/待合并PDF` 标签）。
 *
 * 由初始化时按 pref 标记只执行一次，避免反复跑。
 */
import { STAGING_TAG, findStagingSearch } from './staging-search.js';

interface CleanupApi {
  Searches?: {
    getByLibrary?(libraryId: number): Array<{ search?(): Promise<number[]> }> | Promise<Array<{ search?(): Promise<number[]> }>>;
  };
  Items?: {
    getAsync?(id: number): Promise<unknown>;
    get?(id: number): unknown;
  };
}

export interface StagingCleanupResult {
  /** 被清掉标签的条目数。 */
  cleared: number;
  /** 出错时的原因（成功为空串）。 */
  error: string;
}

export async function clearAllStagingTags(zotero: unknown, libraryId = 1): Promise<StagingCleanupResult> {
  const api = zotero as CleanupApi;
  try {
    const searches = await api.Searches?.getByLibrary?.(libraryId);
    const staging = findStagingSearch(searches as Array<{ name?: string; id?: number }> | undefined);
    if (!staging) return { cleared: 0, error: '' };

    let ids: number[] = [];
    try {
      ids = (await (staging as { search?(): Promise<number[]> }).search?.()) ?? [];
    } catch (error) {
      return { cleared: 0, error: `读取「全文待合并」条目失败：${String((error as Error)?.message ?? error)}` };
    }

    let cleared = 0;
    for (const id of ids) {
      try {
        const item = (await api.Items?.getAsync?.(id)) ?? api.Items?.get?.(id);
        const target = item as
          | { getTags?(): Array<{ tag?: string }>; removeTag?(tag: string): boolean; saveTx?(): Promise<unknown>; save?(): Promise<unknown> }
          | null;
        if (!target?.removeTag) continue;
        const has = (target.getTags?.() ?? []).some((tag) => String(tag?.tag ?? '').trim() === STAGING_TAG);
        if (!has) continue;
        if (!target.removeTag(STAGING_TAG)) continue;
        if (target.saveTx) await target.saveTx();
        else if (target.save) await target.save();
        cleared += 1;
      } catch {
        // 单条失败继续处理其它条目。
      }
    }
    return { cleared, error: '' };
  } catch (error) {
    return { cleared: 0, error: String((error as Error)?.message ?? error) };
  }
}
