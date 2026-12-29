import type { RuntimeItem, RuntimeZotero } from '../runtime.js';
import { clearStagingItem } from './staging-search.js';

/**
 * 「查找全文」下载检测到的 PDF 如何归位，以及“这条文献算不算已经有全文”的判定。
 *
 * 背景：下载目录里出现的新 PDF 先作为独立附件导入文库。归位有两条路：
 *
 *  1. **先看 PDF 自己的 DOI**（{@link adoptDownloadByTextDoi}）：从正文前两页取 DOI，
 *     文库里已有同 DOI 条目时直接把附件挂到该条目下——不新建条目、不触发重复条目插件，
 *     原条目的 key/笔记/数据都不动。
 *  2. 取不到 DOI 或文库里没有这篇文献时，才交给 Zotero 的 PDF 识别器；识别成功会新建
 *     条目，再由 {@link adoptRecognizedDownload} 把副本并回已有条目（或丢弃重复下载）。
 *
 * 完成判定用 {@link countWorkPdfs}：按“同一 DOI 的整篇文献”统计 PDF（原条目 + 识别出的
 * 副本 + 合并后的主条目），条目被合并进别的条目后也能看到新 PDF。
 *
 * 注意：不要只数原条目自己的子附件——识别/合并之后原条目可能已经进回收站，
 * 那样「查找全文」会永远停在“等待下载的 PDF”。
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
  PDFWorker?: {
    getFullText?(itemID: number, maxPages?: number | null): Promise<{ text?: string } | null>;
  };
}

/** 识别后归位的结果：并回已有条目 / 作为重复副本丢弃 / 未处理（交给「全文待合并」流程）。 */
export type DownloadAdoptOutcome = 'attached' | 'dropped' | 'none';

/** 按 PDF 正文 DOI 归位的结果：已挂到条目 / 丢弃重复副本 / 无法判断（交给识别器）。 */
export type DownloadDoiAdoptOutcome = 'attached' | 'dropped' | 'unknown';

export interface DownloadAdoptOptions {
  /**
   * 本次「查找全文」正在处理的条目 id。
   * 同一 DOI 有多个候选条目时优先把 PDF 挂到这些条目上，保证用户眼前那几条能变成“已完成”。
   */
  preferredIds?: ReadonlySet<number>;
  /**
   * 确定了归位目标（挂上 / 判定为重复丢弃）时回调。
   * 调用方可以据此立刻把对应条目标成已完成，不必等下一轮轮询。
   */
  onAdoptTarget?: (target: { libraryId: number; itemKey: string }) => void;
}

function notifyTarget(
  options: DownloadAdoptOptions,
  target: AdoptableItem,
): void {
  try {
    const itemKey = typeof target.key === 'string' ? target.key : '';
    if (!itemKey) return;
    options.onAdoptTarget?.({ libraryId: target.libraryID ?? 1, itemKey });
  } catch {
    // 回调失败不影响归位本身。
  }
}

/** 从 PDF 正文里取第一个像样的 DOI（`10.xxxx/...`），统一小写。 */
export function extractDoiFromText(text: string): string | null {
  const matches = String(text ?? '').match(/10\.\d{4,9}\/[^\s"'<>]+/gi) ?? [];
  for (const match of matches) {
    const doi = match.replace(/[.,;:)\]}'"]+$/, '').toLowerCase();
    if (!/^10\.\d{4,9}\/\S+$/.test(doi) || doi.length <= 9) continue;
    return doi;
  }
  return null;
}

/** 比较和搜索 DOI 时统一去掉前缀、空白并忽略大小写（Zotero 的 DOI "is" 查询区分大小写）。 */
export function normalizeDoiForMatch(value: string | null | undefined): string {
  return String(value ?? '')
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi\s*:\s*/i, '')
    .trim()
    .toLowerCase();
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

async function clearStagingTag(attachment: AdoptableItem): Promise<void> {
  try {
    await clearStagingItem(attachment);
  } catch {
    // 摘标签失败不影响 PDF 归属。
  }
}

/** 统计条目下未删除的 PDF 子附件数量（按最新数据重新读，避免用到缓存的旧子条目列表）。 */
export async function countPdfAttachments(zotero: RuntimeZotero, item: RuntimeItem): Promise<number> {
  const api = zotero as unknown as AdoptableApi;
  try {
    let target: AdoptableItem | null = null;
    if (typeof item.libraryID === 'number' && typeof item.key === 'string' && api.Items?.getByLibraryAndKeyAsync) {
      const fresh = (await api.Items.getByLibraryAndKeyAsync(item.libraryID, item.key)) as
        | AdoptableItem
        | null
        | undefined;
      if (fresh && typeof fresh === 'object' && !Array.isArray(fresh)) target = fresh;
    }
    if (!target) target = item as unknown as AdoptableItem;
    // 子附件列表可能被 Zotero 缓存；刚挂上的 PDF 用缓存会看不到。这里强制从库里重载一次。
    try {
      const reload = (target as { reload?(types: string[], reloadUnchanged?: boolean): Promise<unknown> }).reload;
      if (typeof reload === 'function') await reload.call(target, ['childItems'], true);
    } catch {
      // 某些条目类型不支持 reload，退回普通 loadDataType。
    }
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
    if (!doi) return own;
    const siblings = await sameDoiCandidates(
      api,
      doi,
      item.libraryID ?? 1,
      new Set([item.id]),
    );
    let total = own;
    for (const sibling of siblings) {
      total += await countPdfAttachments(zotero, sibling as unknown as RuntimeItem);
    }
    return total;
  } catch {
    return own;
  }
}

/** 找文库里同 DOI、未删除、且不是给定 id 的普通条目。 */
async function sameDoiCandidates(
  api: AdoptableApi,
  doi: string,
  libraryId: number,
  excludeIds: ReadonlySet<number>,
): Promise<AdoptableItem[]> {
  if (!api.Search) return [];
  const targetDoi = normalizeDoiForMatch(doi);
  if (!targetDoi) return [];
  const search = new api.Search();
  try {
    search.libraryID = libraryId;
  } catch {
    // 某些版本在构造时已绑定文库。
  }
  // Zotero 的 "is" 是精确比较，DOI 大小写不同会漏掉条目；用 LIKE 的 contains
  // 做一次候选召回，再逐个归一化后精确确认。
  search.addCondition?.('DOI', 'contains', targetDoi);
  const ids = (await search.search?.()) ?? [];
  const candidates: AdoptableItem[] = [];
  for (const id of ids) {
    if (excludeIds.has(id)) continue;
    const item = await loadItem(api, id);
    if (!item || item.deleted) continue;
    if (item.isRegularItem && !item.isRegularItem()) continue;
    if (normalizeDoiForMatch(String(item.getField?.('DOI') ?? '')) !== targetDoi) continue;
    candidates.push(item);
  }
  return candidates;
}

/** 本次任务正在处理的条目优先，其次最早入库的那条。 */
function pickTarget(
  candidates: AdoptableItem[],
  preferred: ReadonlySet<number> | undefined,
): AdoptableItem | null {
  if (!candidates.length) return null;
  const sorted = [...candidates].sort((a, b) => {
    const rank = (candidate: AdoptableItem): number => (preferred?.has(candidate.id) ? 0 : 1);
    return rank(a) - rank(b) || a.id - b.id;
  });
  return sorted[0] ?? null;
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
 * 下载的 PDF 先按**自身正文 DOI**归位：文库里已有同 DOI 条目时直接把附件挂过去。
 *
 * 这条路完全不新建条目，因此不触发重复条目插件、也不会让原条目的 key/笔记/数据错位，
 * 是「查找全文」下载最常见的情况（我们要找的这篇本来就在文库）。
 *
 * 取不到 DOI、或文库里没有同 DOI 条目时返回 `unknown`，调用方再走 Zotero 的 PDF 识别器。
 * 目标条目本来就有 PDF 时，这份下载是重复副本，直接丢弃。
 */
export async function adoptDownloadByTextDoi(
  zotero: RuntimeZotero,
  created: RuntimeItem,
  options: DownloadAdoptOptions = {},
): Promise<DownloadDoiAdoptOutcome> {
  const api = zotero as unknown as AdoptableApi;
  try {
    const attachment = created as unknown as AdoptableItem;
    const worker = api.PDFWorker;
    if (!worker?.getFullText) return 'unknown';
    const full = await worker.getFullText(attachment.id, 2);
    const doi = extractDoiFromText(String(full?.text ?? ''));
    if (!doi) return 'unknown';
    const candidates = await sameDoiCandidates(
      api,
      doi,
      attachment.libraryID ?? 1,
      new Set([attachment.id]),
    );
    const target = pickTarget(candidates, options.preferredIds);
    if (!target) return 'unknown';
    notifyTarget(options, target);
    if ((await countPdfAttachments(zotero, target as unknown as RuntimeItem)) > 0) {
      await discardRecognized(api, null, attachment);
      return 'dropped';
    }
    attachment.parentItemID = target.id;
    await saveItem(attachment);
    await clearStagingTag(attachment);
    return 'attached';
  } catch {
    return 'unknown';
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
    if (!api.Items?.getAsync) return 'none';
    const attachment = created as unknown as AdoptableItem;
    const parentId = Number(attachment.parentItemID ?? 0) || null;
    const recognized = parentId ? await loadItem(api, parentId) : null;
    const doiSource = recognized && !recognized.deleted ? recognized : attachment;
    const doi = String(doiSource.getField?.('DOI') ?? '').trim();
    if (!doi) return 'none';

    const exclude = new Set<number>([attachment.id]);
    if (recognized) exclude.add(recognized.id);
    const candidates = await sameDoiCandidates(api, doi, attachment.libraryID ?? 1, exclude);
    const target = pickTarget(candidates, options.preferredIds);
    if (!target) return 'none';
    notifyTarget(options, target);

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
    await clearStagingTag(attachment);
    return 'attached';
  } catch {
    return 'none';
  }
}
