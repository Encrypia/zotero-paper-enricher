import type { JobContext } from '../../contracts/jobs.js';
import type { InstitutionAccess } from '../../ui/institution-access.js';
import type { RuntimeItem, RuntimeZotero } from '../runtime.js';
import { isSupportedItemType } from '../item-route.js';
import { openProgressWindow, type ProgressHandle } from './progress-dialog.js';
import { ExternalFulltextQueue } from './external-fulltext-queue.js';
import { findNewPdf, detectDownloadDir } from './download-dir.js';
import { ensureStagingSearch, markStagingItem, clearStagingItem, clearMergedStagingTags } from './staging-search.js';

/**
 * 条目右键「查找全文」。
 *
 * 规则：
 *  - 逐条处理，同一时刻只有一条显示「已在Zotero窗口打开」；
 *  - 需要外部浏览器的条目最多同时 3 条在飞，其余排队；
 *  - 完成判定：该条目出现新 PDF（Connector 保存/合并后）→「已完成」；
 *  - 行内「取消」立即结束该条，不需要等任何超时。
 */
export function bindNativeFulltextMenu(
  z: RuntimeZotero,
  access: InstitutionAccess,
  context: (id: string, signal: AbortSignal) => JobContext,
): () => void {
  const attachments = z.Attachments as { addAvailableFiles?(items: RuntimeItem[], options?: unknown): Promise<unknown> } | undefined;
  const original = attachments?.addAvailableFiles;
  if (!attachments || !original || !access.ensureFulltext) return () => {};
  const ensure = access.ensureFulltext;
  let controller: AbortController | undefined;
  let active: Promise<unknown> | undefined;

  const countPdfs = async (item: RuntimeItem): Promise<number> => {
    try {
      const items = (z as unknown as { Items?: { getByLibraryAndKeyAsync?: (lib: number, key: string) => Promise<RuntimeItem | null>; getAsync?: (id: number) => Promise<unknown> } }).Items;
      const fresh = await items?.getByLibraryAndKeyAsync?.(item.libraryID, item.key);
      if (!fresh || Array.isArray(fresh)) return 0;
      await (fresh as RuntimeItem & { loadDataType?: (type: string) => Promise<void> }).loadDataType?.('childItems');
      const ids = (fresh as RuntimeItem & { getAttachments?: () => number[] }).getAttachments?.() ?? [];
      let count = 0;
      for (const id of ids) {
        const child = (await items?.getAsync?.(id)) as { deleted?: boolean; attachmentContentType?: string } | null;
        if (child && !child.deleted && child.attachmentContentType === 'application/pdf') count += 1;
      }
      return count;
    } catch {
      return 0;
    }
  };

  /** 把新导入的条目自动加入当前收藏夹（运行期间生效）。 */
  const registerCollectionFiler = (): (() => void) => {
    try {
      const api = z as unknown as {
        getMainWindow?: () => {
          ZoteroPane?: { getSelectedCollection?: () => unknown };
        } | null;
        Notifier?: {
          registerObserver?: (observer: unknown, types: string[]) => unknown;
          unregisterObserver?: (observer: unknown) => void;
        };
        Items?: {
          getAsync?: (id: number) => Promise<unknown>;
          get?: (id: number) => unknown;
        };
      };
      const selected = api.getMainWindow?.()?.ZoteroPane?.getSelectedCollection?.();
      const collectionID =
        selected && typeof selected === 'object'
          ? (selected as { id?: number }).id ?? null
          : typeof selected === 'number'
            ? selected
            : null;
      if (!collectionID || !api.Notifier?.registerObserver) return () => {};

      const observer = {
        notify: async (_event: string, type: string, ids: number[]) => {
          if (type !== 'item') return;
          for (const id of ids) {
            try {
              const item = (await api.Items?.getAsync?.(id)) as
                | {
                    deleted?: boolean;
                    isAttachment?: () => boolean;
                    isRegularItem?: () => boolean;
                    parentItemID?: number;
                    addToCollection?: (collectionID: number) => void;
                  }
                | null;
              if (!item || item.deleted) continue;
              if (stagingIds.has(id)) continue;
              let target = item;
              if (item.isAttachment?.() && item.parentItemID) {
                target = ((await api.Items?.getAsync?.(item.parentItemID)) as typeof item) ?? null;
                if (!target) continue;
              }
              if (target.isRegularItem?.() !== true) continue;
              target.addToCollection?.(collectionID);
            } catch {
              // 单个条目失败不影响其它条目。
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
  };

  /** 最近由本插件导入、尚未合并的条目：不要再归档到当前收藏夹。 */
  const stagingIds = new Set<number>();

  /** 把 PDF 导入文库（不指定父条目），合并交给重复条目插件。返回导入的条目（失败为 null）。 */
  const importPdfToLibrary = async (file: string): Promise<RuntimeItem | null> => {
    try {
      const api = z as unknown as {
        Attachments?: { importFromFile?(options: Record<string, unknown>): Promise<unknown> };
        File?: { pathToFile?(path: string): unknown };
      };
      const target = api.File?.pathToFile?.(file) ?? file;
      const created = (await api.Attachments?.importFromFile?.({ file: target })) as RuntimeItem | undefined;
      if (!created) return null;
      stagingIds.add(created.id);
      // 打「待合并」标签，并确保虚拟收藏夹（保存的检索）存在。
      try {
        await markStagingItem(created);
        await ensureStagingSearch(z, created.libraryID ?? 1);
      } catch {
        // 标记失败不影响导入本身。
      }
      return created;
    } catch { return null; }
  };

  /**
   * 尽力让 Zotero 从 PDF 里识别元数据（等价于界面上的“抓取 PDF 元数据”）。
   * 只调用 Zotero 自己的识别器；不可用就跳过，绝不由插件猜测归属。
   */
  const recognizePdfMetadata = async (item: RuntimeItem): Promise<void> => {    try {
      const api = z as unknown as {
        RecognizeDocument?: { recognizeItems?(items: RuntimeItem[]): Promise<unknown> };
        Attachments?: { recognizeDocument?(items: RuntimeItem[]): Promise<unknown> };
      };
      if (typeof api.RecognizeDocument?.recognizeItems === 'function') {
        await api.RecognizeDocument.recognizeItems([item]);
        return;
      }
      if (typeof api.Attachments?.recognizeDocument === 'function') {
        await api.Attachments.recognizeDocument([item]);
      }
    } catch {
      // 识别失败不影响导入结果。
    }
  };

  /**
   * 同 DOI 的文献已经有 PDF 时，不再保留刚导入的这份副本：
   * 否则“下载检测”导入的独立 PDF 再被合并回去，同一篇就会出现两个 PDF。
   */
  const dropDuplicateOfExisting = async (created: RuntimeItem): Promise<boolean> => {
    try {
      const doi = String((created as { getField?: (field: string) => string }).getField?.('DOI') ?? '').trim();
      if (!doi) return false;
      const api = z as unknown as {
        Search?: new () => { libraryID?: number; addCondition?(condition: string, operator: string, value: unknown): void; search?(): Promise<number[]> };
        Items?: { getAsync?(id: number): Promise<unknown>; trashTx?(ids: number | number[]): Promise<unknown> };
      };
      if (!api.Search || !api.Items?.getAsync) return false;
      const search = new api.Search();
      search.libraryID = created.libraryID ?? 1;
      search.addCondition?.('DOI', 'is', doi);
      const ids = (await search.search?.()) ?? [];
      for (const id of ids) {
        if (id === created.id) continue;
        const item = (await api.Items.getAsync(id)) as { deleted?: boolean; getAttachments?(): number[] } | null;
        if (!item || item.deleted) continue;
        for (const childId of item.getAttachments?.() ?? []) {
          const child = (await api.Items.getAsync(childId)) as { deleted?: boolean; attachmentContentType?: string } | null;
          if (child && !child.deleted && child.attachmentContentType === 'application/pdf') {
            await api.Items.trashTx?.(created.id);
            stagingIds.delete(created.id);
            return true;
          }
        }
      }
    } catch {
      // 查询失败时保留导入结果，不影响主流程。
    }
    return false;
  };

  const wrapped = async function (this: unknown, items: RuntimeItem[], options?: unknown): Promise<unknown> {
    const journals = items.filter((item) => !item.deleted && isSupportedItemType(item.itemType));
    if (options !== undefined || !journals.length) return original.call(this, items, options);
    if (active) {
      await active;
      if (attachments.addAvailableFiles !== wrapped) return;
      return wrapped.call(this, items, options);
    }
    const run = new AbortController();
    controller = run;
    const dialog: ProgressHandle = openProgressWindow(z, '查找全文');
    const stopFiler = registerCollectionFiler();
    const ctx = context(`paper-enricher-find-file-${Date.now()}`, run.signal);
    // 下载检测设置：设置页可开关并“获取”实际目录。
    const prefApi = z as unknown as { Prefs?: { get(key: string, def?: unknown): unknown; set?(key: string, value: unknown): void } };
    let downloadSettings = { enabled: true, dir: '' };
    try {
      const raw = prefApi.Prefs?.get('extensions.zotero.paper-enricher.fulltext.institution', '');
      const config = typeof raw === 'string' && raw ? JSON.parse(raw) : null;
      if (config?.download) downloadSettings = { enabled: config.download.enabled !== false, dir: String(config.download.dir ?? '') };
    } catch { }
    if (!downloadSettings.dir) {
      try {
        const raw = prefApi.Prefs?.get('extensions.zotero.paper-enricher.fulltext.downloadSettings', '');
        if (typeof raw === 'string' && raw) downloadSettings = { ...downloadSettings, ...JSON.parse(raw) };
      } catch { }
    }
    const downloadEnabled = downloadSettings.enabled !== false;
    let downloadDir = String(downloadSettings.dir ?? '');
    if (downloadEnabled && !downloadDir) {
      try { downloadDir = await detectDownloadDir(); } catch { downloadDir = ''; }
    }

    // 等待外部浏览器的条目：id -> 基线与 ref
    const pending = new Map<number, { item: RuntimeItem; baseline: number; since?: number }>();
    const queuedExternal = new Set<number>();
    const externalQueue = new ExternalFulltextQueue(3);
    const cancelled = new Set<number>();
    const importedFiles = new Set<string>();

    /** 已导入下载文件的去重键：去副本后缀的文件名 + 大小；跨运行保留，避免下次再导一遍。 */
    const IMPORTED_PREF = 'extensions.zotero.paper-enricher.fulltext.download.imported';
    const loadImportedKeys = (): string[] => {
      try {
        const raw = prefApi.Prefs?.get(IMPORTED_PREF, '');
        const list = typeof raw === 'string' && raw ? JSON.parse(raw) : [];
        return Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === 'string') : [];
      } catch {
        return [];
      }
    };
    const rememberImportedKey = (key: string): void => {
      try {
        const list = loadImportedKeys();
        if (list.includes(key)) return;
        list.push(key);
        prefApi.Prefs?.set?.(IMPORTED_PREF, JSON.stringify(list.slice(-200)));
      } catch {
        // 写偏好失败不影响导入。
      }
    };
    const importedDownloads = new Set<string>(loadImportedKeys());
    const isDuplicateDownload = async (file: string, seen: Set<string>): Promise<boolean> => {
      try {
        const api = z as unknown as {
          IOUtils?: { stat?(path: string): Promise<{ size?: number }> };
        };
        const base = String(file).split(/[\\/]/).pop() ?? String(file);
        const normalized = base.replace(/\s*\(\d+\)(?=\.[^.]+$)/, '').trim();
        let size = 0;
        try {
          size = (await api.IOUtils?.stat?.(file))?.size ?? 0;
        } catch {
          size = 0;
        }
        const key = `${normalized}|${size}`;
        if (seen.has(key)) return true;
        seen.add(key);
        rememberImportedKey(key);
        return false;
      } catch {
        return false;
      }
    };

    const pollPending = async (): Promise<void> => {
      // 每轮只扫一次下载目录：把所有“尚未导入”的新 PDF 都导入文库（不做归属判断）。
      if (downloadEnabled && downloadDir && pending.size > 0) {
        const since = Math.min(...[...pending.values()].map((entry) => entry.since ?? Date.now()));
        const title = String(pending.values().next().value?.item.getField('title') ?? '');
        for (let guard = 0; guard < 5; guard += 1) {
          const found = await findNewPdf(downloadDir, since, title);
          if (!found || importedFiles.has(found.file)) break;
          if (await isDuplicateDownload(found.file, importedDownloads)) break;
          importedFiles.add(found.file);
          const created = await importPdfToLibrary(found.file);
          if (created) {
            await recognizePdfMetadata(created);
            await dropDuplicateOfExisting(created);
          }
        }
      }
      for (const id of [...pending.keys()]) {
        if (cancelled.has(id)) {
          dialog.updateRow(id, 'failed', '已取消');
          pending.delete(id);
          continue;
        }
        const entry = pending.get(id);
        if (!entry) continue;
        const pdfs = await countPdfs(entry.item);
        if (pdfs > entry.baseline) {
          // 合并成功：清掉可能被并入原条目的「待合并」标签，虚拟收藏夹只保留未合并的。
          try { await clearStagingItem(entry.item); } catch { }
          dialog.updateRow(id, 'ok', '已完成');
          pending.delete(id);
          externalQueue.finish(String(id));
          queuedExternal.delete(id);
          continue;
        }
        // 下载文件统一在每轮开头整体导入（见 pollPending 开头），这里只更新等待文案。
        if (downloadEnabled && !downloadDir) {
          dialog.updateRow(id, 'pending', '未设置浏览器下载目录');
        } else if (entry.since && Date.now() - entry.since > 20000 && !importedFiles.size) {
          dialog.updateRow(id, 'pending', '等待下载的 PDF（可点取消）');
        }

      }
    };

    active = (async () => {
      for (const item of journals) dialog.addRow({ id: item.id, label: String(item.getField('title') ?? '') });
      for (const [index, item] of journals.entries()) {
        if (run.signal.aborted) break;
        await pollPending();
        const cancelHit = dialog.takeCancelled();
        if (cancelHit !== null) {
          cancelled.add(cancelHit);
          dialog.updateRow(cancelHit, 'failed', '已取消');
          pending.delete(cancelHit);
          externalQueue.finish(String(cancelHit));
          queuedExternal.delete(cancelHit);
        }
        if (cancelled.has(item.id)) continue;
        if (dialog.isCancelled()) { run.abort(); break; }
        // 外部页签上限 3：占满时等其中一条结束
        while (pending.size >= 3) {
          if (run.signal.aborted) break;
          await new Promise((resolve) => setTimeout(resolve, 1000));
          await pollPending();
          const again = dialog.takeCancelled();
          if (again !== null) { cancelled.add(again); dialog.updateRow(again, 'failed', '已取消'); pending.delete(again); externalQueue.finish(String(again)); queuedExternal.delete(again); }
        }
        if (cancelled.has(item.id)) continue;
        if (run.signal.aborted) break;
        // 没有 DOI：直接判失败，不打开浏览器、不占外部名额（中文文献需手动检索）。
        const doi = String(item.getField('DOI') ?? '').trim();
        // 中文库自有 DOI（未在 doi.org 注册）无法解析：直接失败，不开浏览器、不占名额。
        const nativeCnDoi = /^10\.(?:3969|16445|11975|11884|7524|11973|12060|16798|13245)\//i.test(doi);
        if (!doi || nativeCnDoi) {
          dialog.updateRow(item.id, 'failed', '');
          continue;
        }
        const baseline = await countPdfs(item);
        dialog.updateRow(item.id, 'pending', '正在处理');
        // 外部 open 只在这里登记；内部尚未结束的条目不占外部名额。
        const applyResult = (result: { ok?: boolean; pending?: boolean; externalUrl?: string }): void => {
          // 已取消或已中止的条目，迟到的结果一律忽略（不能再去打开网页）。
          if (run.signal.aborted || cancelled.has(item.id)) return;
          if (result.ok === true) {
            dialog.updateRow(item.id, 'ok', '已完成');
            externalQueue.finish(String(item.id));
            pending.delete(item.id);
            return;
          }
          if (result.externalUrl) {
            dialog.updateRow(item.id, 'pending', '排队等待外部浏览器');
            pending.set(item.id, { item, baseline, since: Date.now() });
            queuedExternal.add(item.id);
            externalQueue.enqueue(String(item.id), () => {
              // 排队期间被取消：不打开浏览器。
              if (cancelled.has(item.id) || run.signal.aborted) {
                pending.delete(item.id);
                externalQueue.finish(String(item.id));
                return;
              }
              try {
                const opener = access as InstitutionAccess & { openUrl?: (url: string) => void };
                if (!opener.openUrl) throw Error('外部浏览器打开通道不可用');
                opener.openUrl(result.externalUrl!);
                dialog.updateRow(item.id, 'pending', '已在外部浏览器打开');
              } catch {
                dialog.updateRow(item.id, 'failed', '');
                pending.delete(item.id);
                externalQueue.finish(String(item.id));
              }
            });
            return;
          }
          // 真正失败：不占用外部名额。
          dialog.updateRow(item.id, 'failed', '');
          pending.delete(item.id);
        };
        try {
          // 内部流程可能很久：15 秒后先推进批次，但任务继续，结束后再回填该行。
          const ensureCall = ensure(
            { libraryId: item.libraryID, itemKey: item.key },
            ctx,
            { number: index + 1, total: journals.length },
          ) as Promise<{ ok?: boolean; pending?: boolean; externalUrl?: string }>;
          const raced = await Promise.race([
            ensureCall,
            new Promise((resolve) => setTimeout(() => resolve({ __timeout: true }), 15000)),
          ]);
          if ((raced as { __timeout?: boolean }).__timeout) {
            dialog.updateRow(item.id, 'pending', '正在处理');
            void ensureCall.then(applyResult).catch(() => {
              if (!run.signal.aborted) dialog.updateRow(item.id, 'failed', '');
            });
          } else {
            applyResult(raced as { ok?: boolean; pending?: boolean; externalUrl?: string });
          }
        } catch {
          if (!run.signal.aborted) dialog.updateRow(item.id, 'failed', '');
        }
      }
      // 收尾：继续等未完成的外部条目（只能由 PDF 导入或你点取消结束）
      while (pending.size > 0 && !run.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await pollPending();
        const again = dialog.takeCancelled();
        if (again !== null) {
          cancelled.add(again);
          dialog.updateRow(again, 'failed', '已取消');
          pending.delete(again);
          externalQueue.finish(String(again));
          queuedExternal.delete(again);
        }
      }
      // 结束后清掉“已合并但还带标签”的残留（附件已有父条目即视为已合并）。
      try { await clearMergedStagingTags(z); } catch { }
      dialog.finish();
      const others = items.filter((item) => !journals.includes(item));
      if (others.length && !run.signal.aborted) await original.call(this, others);
    })();
    try {
      return await active;
    } finally {
      stopFiler();
      externalQueue.stop();
      active = undefined;
      controller = undefined;
    }
  };
  attachments.addAvailableFiles = wrapped;
  return () => {
    controller?.abort();
    if (attachments.addAvailableFiles === wrapped) attachments.addAvailableFiles = original;
  };
}
