import type { RuntimeItem, RuntimeZotero } from '../runtime.js';
import { clearStagingItem } from './staging-search.js';

/**
 * 「查找全文」下载检测到的 PDF 如何归位，以及“这条文献算不算已经有全文”的判定。
 *
 * 背景：下载目录里出现的新 PDF 先作为独立附件导入文库，再交给 Zotero 的
 * PDF 识别器识别元数据。识别成功时 Zotero 会**新建一个条目**并把 PDF 挂到它下面；
 * 这个新条目通常就是文库里已有条目的副本（DOI 相同）。如果放着不管，就会出现：
 *
 *  - 文库里多出一份重复条目；
 *  - 「查找全文」只盯着原条目的子附件，永远等不到新 PDF，进度窗口一直卡在“等待下载的 PDF”；
 *  - 即使后来手工合并，被合并的条目已经进回收站，按 id/子附件也判定不到“已完成”。
 *
 * 这里的两个能力：
 *
 *  - {@link adoptRecognizedDownload}：识别出的副本如果和已有条目 DOI 相同，
 *    就用 Zotero 官方合并把它并回已有条目（PDF、集合、标签、关系一起过去，副本进回收站）；
 *    已有条目本来就有 PDF 时直接丢弃这份重复下载。
 *  - {@link countWorkPdfs}：按“同一 DOI 的整篇文献”统计 PDF 数（原条目 + 识别出的副本），
 *    作为「已完成」判定的基线与后续检查，避免条目被合并后统计不到。
 */

interface AdoptableItem {
  id: number;
  key?: string;
  libraryID?: number;
  deleted?: boolean;
  parentItemID?: number | null;
  attachmentContentType?: string | null;
  getField?(field: string): string;
  getAttachments?(): number[];
  loadDataType?(type: string): Promise<unknown>;
  isRegularItem?(): boolean;
  getTags?(): Array<{ tag?: string }>;
  removeTag?(tag: string): boolean;
  saveTx?(): Promise<unknown>;
  save?(): Promise<unknown>;
}

interface AdoptableApi {
  Items?: {
    getAsync?(ids: number | number[]): Promise<unknown>;
    getByLibraryAndKeyAsync?(libraryID: number, key: string): Promise<unknown>;
    merge?(master: unknown, others: unknown[]): Promise<unknown>;
    trashTx?(ids: number | number[]): Promise<unknown>;
  };
  Search?: new () => {
    libraryID?: number;
    addCondition?(condition: string, operator: string, value: unknown): void;
    search?(): Promise<number[]>;
  };
}

/** 一次“归位”的结果：并回已有条目 / 作为重复副本丢弃 / 未处理（交给「全文待合并」流程）。 */
export type DownloadAdoptOutcome = 'attached' | 'dropped' | 'none';

export interface DownloadAdoptOptions {
  /**
   * 本次「查找全文」正在处理的条目 id。
   * 同一 DOI 有多个候选条目时优先把 PDF 挂到这些条目上，保证用户眼前那几条能变成“已完成”。
   */
  preferredIds?: ReadonlySet<number>;
}

async function loadItem(api: AdoptableApi, id: number): Promise<AdoptableItem | null> {
  try {
    const item = (await api.Items?.getAsync?.(id)) as AdoptableItem | null | undefined;
    return item && typeof item === 'object' ? item : null;
  } catch {
    return null;
  }
}

async function saveItem(item: AdoptableItem): Promise<void> {
  if (typeof item.saveTx === 'function') {
    await item.saveTx();
    return;
  }
  if (typeof item.save === 'function') await item.save();
}

/** 统计条目下未删除的 PDF 子附件数量（按最新数据重新读，避免用到缓存的旧子条目列表）。 */
export async function countPdfAttachments(zotero: RuntimeZotero, item: RuntimeItem): Promise<number> {
  const api = zotero as unknown as AdoptableApi;
  try {
    let target: AdoptableItem | null = null;
    if (typeof item.libraryID === 'number' && typeof item.key === 'string' && api.Items?.getByLibraryAndKeyAsync) {
      const fresh = (await api.Items.getByLibraryAndKeyAsync(item.libraryID, item.key)) as AdoptableItem | null | undefined;
      if (fresh && typeof fresh === 'object' && !Array.isArray(fresh)) target = fresh;
    }
    if (!target) target = item as unknown as AdoptableItem;
    await target.loadDataType?.('childItems');
    const ids = target.getAttachments?.() ?? [];
    let count = 0;
    for (const id of ids) {
      const child = (await api.Items?.getAsync?.(id)) as
        | { deleted?: boolean; attachmentContentType?: string | null }
        | null
        | undefined;
      if (child && !child.deleted && child.attachmentContentType === 'application/pdf') count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

/**
 * 按“同一 DOI 的整篇文献”统计 PDF：条目本身 + 文库里同 DOI 的其它条目（识别出的副本、合并后的主条目）。
 *
 * 条目被合并进别的条目后自身已进回收站，只数它自己会永远得到 0；按 DOI 统计才能看到
 * “这篇文献确实多了一份 PDF”。
 */
export async function countWorkPdfs(zotero: RuntimeZotero, item: RuntimeItem): Promise<number> {
  const api = zotero as unknown as AdoptableApi;
  const own = await countPdfAttachments(zotero, item);
  try {
    const doi = String(item.getField?.('DOI') ?? '').trim();
    if (!doi || !api.Search) return own;
    const search = new api.Search();
    try {
      search.libraryID = item.libraryID;
    } catch {
      // 某些版本在构造时已绑定文库。
    }
    search.addCondition?.('DOI', 'is', doi);
    const ids = (await search.search?.()) ?? [];
    let total = own;
    for (const id of ids) {
      if (id === item.id) continue;
      const sibling = await loadItem(api, id);
      if (!sibling || sibling.deleted) continue;
      total += await countPdfAttachments(zotero, sibling as unknown as RuntimeItem);
    }
    return total;
  } catch {
    return own;
  }
}

/** 丢弃识别出来的副本：有副本条目就整条进回收站（子附件跟着走），否则丢弃独立附件。 */
async function discardRecognized(
  api: AdoptableApi,
  recognized: AdoptableItem | null,
  attachment: AdoptableItem,
): Promise<void> {
  try {
    if (recognized && !recognized.deleted) await api.Items?.trashTx?.(recognized.id);
    else await api.Items?.trashTx?.(attachment.id);
  } catch {
    // 丢弃失败也不影响主流程：最多留下一份待合并 PDF。
  }
}

/**
 * 把“识别成新条目”的下载 PDF 并回文库里已有的同 DOI 条目。
 *
 * 规则：
 *  1. 取识别条目的 DOI；没有 DOI（识别失败/识别不出）时不动，交给「全文待合并」流程。
 *  2. 找文库里其它同 DOI 且未删除的条目；一个都没有时保持原样（这是文库里还没有的文献）。
 *  3. 候选里优先本次「查找全文」正在处理的条目，其次最早入库的那条：
 *     - 该条目还没有 PDF → 用 Zotero 官方合并把识别副本并进去（原条目从此有全文）；
 *     - 该条目已经有 PDF → 这份下载是重复副本，直接丢弃。
 */
export async function adoptRecognizedDownload(
  zotero: RuntimeZotero,
  created: RuntimeItem,
  options: DownloadAdoptOptions = {},
): Promise<DownloadAdoptOutcome> {
  const api = zotero as unknown as AdoptableApi;
  try {
    if (!api.Search || !api.Items?.getAsync) return 'none';
    const attachment = created as unknown as AdoptableItem;
    const parentId = Number(attachment.parentItemID ?? 0) || null;
    const recognized = parentId ? await loadItem(api, parentId) : null;
    const doiSource = recognized && !recognized.deleted ? recognized : attachment;
    const doi = String(doiSource.getField?.('DOI') ?? '').trim();
    if (!doi) return 'none';

    const search = new api.Search();
    try {
      search.libraryID = attachment.libraryID ?? 1;
    } catch {
      // 某些版本在构造时已绑定文库。
    }
    search.addCondition?.('DOI', 'is', doi);
    const ids = (await search.search?.()) ?? [];
    const candidates: AdoptableItem[] = [];
    for (const id of ids) {
      if (id === attachment.id || (recognized && id === recognized.id)) continue;
      const item = await loadItem(api, id);
      if (!item || item.deleted) continue;
      if (item.isRegularItem && !item.isRegularItem()) continue;
      candidates.push(item);
    }
    if (!candidates.length) return 'none';

    const preferred = options.preferredIds;
    candidates.sort((a, b) => {
      const rank = (candidate: AdoptableItem): number => (preferred?.has(candidate.id) ? 0 : 1);
      return rank(a) - rank(b) || a.id - b.id;
    });
    const target = candidates[0];
    if (!target) return 'none';

    if ((await countPdfAttachments(zotero, target as unknown as RuntimeItem)) > 0) {
      await discardRecognized(api, recognized, attachment);
      return 'dropped';
    }

    if (recognized && !recognized.deleted) {
      if (api.Items?.merge) {
        await api.Items.merge(target, [recognized]);
      } else {
        // 没有合并入口时退化为“把附件挂过去”，再把空副本进回收站。
        attachment.parentItemID = target.id;
        await saveItem(attachment);
        await api.Items?.trashTx?.(recognized.id);
      }
    } else {
      attachment.parentItemID = target.id;
      await saveItem(attachment);
    }
    // PDF 已挂到条目下，不再属于「全文待合并」。
    try {
      await clearStagingItem(attachment);
    } catch {
      // 摘标签失败不影响 PDF 归属。
    }
    return 'attached';
  } catch {
    return 'none';
  }
}
