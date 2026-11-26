import type { JobContext } from '../../contracts/jobs.js';
import type { InstitutionAccess } from '../../ui/institution-access.js';
import type { RuntimeItem, RuntimeZotero } from '../runtime.js';
import { isSupportedItemType } from '../item-route.js';
import { openProgressWindow, type ProgressHandle } from './progress-dialog.js';
import { ExternalFulltextQueue } from './external-fulltext-queue.js';
import { findNewPdf, detectDownloadDir } from './download-dir.js';
import { STAGING_TAG } from './staging-column.js';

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

  /** 临时下载未合并的 PDF 放这里，避免混进正在处理的收藏夹。 */
  const STAGING_COLLECTION_NAME = '全文待合并';
  /** 最近由本插件导入、尚未合并的条目：这些条目不要再被归档到当前收藏夹。 */
  const stagingIds = new Set<number>();

  /** 找到或创建「全文待合并」收藏夹；失败返回 null。 */
  const ensureStagingCollection = async (libraryId: number): Promise<number | null> => {
    try {
      const api = z as unknown as {
        Collections?: {
          getByLibrary?(libraryId: number, recursive?: boolean): Promise<Array<{ id: number; name?: string }>> | Array<{ id: number; name?: string }>;
        };
        Collection?: new () => {
          libraryID?: number;
          name?: string;
          id?: number;
          saveTx?(): Promise<unknown>;
          save?(): Promise<unknown>;
        };
      };
      const existing = (await api.Collections?.getByLibrary?.(libraryId, true)) ?? [];
      for (const collection of existing) {
        if (String(collection.name ?? '').trim() === STAGING_COLLECTION_NAME) return collection.id;
      }
      const Ctor = api.Collection;
      if (!Ctor) return null;
      const created = new Ctor();
      created.libraryID = libraryId;
      created.name = STAGING_COLLECTION_NAME;
      if (created.saveTx) await created.saveTx();
      else if (created.save) await created.save();
      return typeof created.id === 'number' ? created.id : null;
    } catch {
      return null;
    }
  };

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
      // 打标记：条目树里的「待合并」列据此显示图标。
      try {
        const tagApi = created as RuntimeItem & { addTag?(tag: string): boolean; saveTx?(): Promise<unknown>; save?(): Promise<unknown> };
        if (tagApi.addTag?.(STAGING_TAG)) {
          if (tagApi.saveTx) await tagApi.saveTx();
          else if (tagApi.save) await tagApi.save();
        }
      } catch {
        // 打标签失败不影响导入。
      }
      // 放进专属收藏夹「全文待合并」，不进入当前工作收藏夹。
      try {
        const stagingId = await ensureStagingCollection(created.libraryID ?? 1);
        if (stagingId) await created.addToCollection?.(stagingId);
      } catch {
        // 归档失败不影响导入本身。
      }
      return created;
    } catch { return null; }
  };

  /**
   * 尽力让 Zotero 从 PDF 里识别元数据（等价于界面上的“抓取 PDF 元数据”）。
   * 只调用 Zotero 自己的识别器；不可用就跳过，绝不由插件猜测归属。
   */
  const recognizePdfMetadata = async (item: RuntimeItem): Promise<void> => {
    try {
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
    const prefApi = z as unknown as { Prefs?: { get(key: string, def?: unknown): unknown } };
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

    const pollPending = async (): Promise<void> => {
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
          dialog.updateRow(id, 'ok', '已完成');
          pending.delete(id);
          externalQueue.finish(String(id));
          queuedExternal.delete(id);
          continue;
        }
        // 下载文件：先导入文库；若重复条目插件没合并，再把附件挂到本条（确定性归属）。
        if (downloadEnabled && downloadDir) {
          const found = await findNewPdf(downloadDir, entry.since ?? 0, String(entry.item.getField('title') ?? ''));
          if (found && !importedFiles.has(found.file)) {
            importedFiles.add(found.file);
            dialog.updateRow(id, 'pending', '已导入文库，等待合并（可取消）');
            const created = await importPdfToLibrary(found.file);
            // 让 Zotero 自己从 PDF 里识别元数据（DOI/标题），重复条目插件才可能合并。
            if (created) await recognizePdfMetadata(created);
          }
        } else if (downloadEnabled && !downloadDir) {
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
          if (run.signal.aborted) return;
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
