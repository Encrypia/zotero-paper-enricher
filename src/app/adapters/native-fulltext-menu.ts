import type { JobContext } from '../../contracts/jobs.js';
import type { InstitutionAccess } from '../../ui/institution-access.js';
import type { RuntimeItem, RuntimeZotero } from '../runtime.js';
import { isSupportedItemType } from '../item-route.js';
import { openProgressWindow, type ProgressHandle } from './progress-dialog.js';
import { ExternalFulltextQueue } from './external-fulltext-queue.js';
import { listNewPdfs, detectDownloadDir } from './download-dir.js';
import { adoptDownloadByTextDoi, adoptRecognizedDownload, countPdfAttachments, countWorkPdfs } from './downloaded-pdf-adopt.js';
import { createFulltextBlacklist, readSkipFailed, writeSkipFailed } from './fulltext-blacklist.js';
import type { DoiResolution } from './doi-resolution.js';
import { createMemoryPrefAccess, readJsonPref, type PrefAccess } from './prefs.js';
import { ensureStagingSearch, markStagingItem, clearStagingItem, clearMergedStagingTags } from './staging-search.js';

/**
 * 条目右键「查找全文」。
 *
 * 规则：
 *  - 逐条处理，同一时刻只有一条显示「已在Zotero窗口打开」；
 *  - **分析不阻塞**：先把所有条目分析完，需要外部浏览器的 DOI 全部交给队列；
 *    队列只同时打开 N 个浏览器（设置里可调，默认 3），其余排队，名额空出自动打开下一条；
 *  - 完成判定：该条目（同 DOI 的整篇文献，含识别出的副本、合并后的主条目）出现新 PDF →「已完成」；
 *  - 行内「取消」立即结束该条，不需要等任何超时，并把该条记进「手动取消黑名单」；
 *  - 进度窗口勾选「跳过失败项目」时，跳过黑名单里的文献；不勾选则照旧完整扫描。
 */
/**
 * 独立运行一次「查找全文（增强）」（供我们自己的右键菜单项使用）。
 *
 * 不长期替换 Zotero 原生的 `addAvailableFiles`：临时安装包装器 → 运行 → 立即恢复，
 * 这样原版「查找全文」菜单仍走 Zotero 原生实现，两个入口互不干扰。
 */
let standaloneRunning = false;
export async function runFulltextMenuFlow(
  z: RuntimeZotero,
  access: InstitutionAccess,
  context: (id: string, signal: AbortSignal) => JobContext,
  preferences: PrefAccess | undefined,
  items: RuntimeItem[],
  checkDoi?: (doi: string, signal?: AbortSignal) => Promise<DoiResolution>,
): Promise<unknown> {
  if (standaloneRunning) return undefined;
  standaloneRunning = true;
  const unbind = bindNativeFulltextMenu(z, access, context, preferences, checkDoi);
  const attachments = z.Attachments as { addAvailableFiles?: (items: RuntimeItem[], options?: unknown) => Promise<unknown> } | undefined;
  const runner = attachments?.addAvailableFiles;
  try {
    return await runner?.call(attachments, items);
  } finally {
    unbind();
    standaloneRunning = false;
  }
}

export function bindNativeFulltextMenu(
  z: RuntimeZotero,
  access: InstitutionAccess,
  context: (id: string, signal: AbortSignal) => JobContext,
  preferences?: PrefAccess,
  checkDoi?: (doi: string, signal?: AbortSignal) => Promise<DoiResolution>,
): () => void {
  const attachments = z.Attachments as { addAvailableFiles?(items: RuntimeItem[], options?: unknown): Promise<unknown> } | undefined;
  const original = attachments?.addAvailableFiles;
  if (!attachments || !original || !access.ensureFulltext) return () => {};
  const ensure = access.ensureFulltext;
  const prefAccess: PrefAccess = preferences ?? createMemoryPrefAccess();
  const doiCheck = checkDoi;
  let controller: AbortController | undefined;
  let active: Promise<unknown> | undefined;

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
    /** 行内取消的即时处理入口；等 pending/队列建好后再赋值。 */
    let cancelRowRequest: ((id: number) => void) | null = null;
    const dialog: ProgressHandle = openProgressWindow(z, '查找全文', {
      skipFailed: readSkipFailed(prefAccess),
      onSkipFailedChange: (value) => writeSkipFailed(prefAccess, value),
      // 点行标题的 DOI：直接用系统浏览器打开（走机构代理配置，若已设置）。
      openUrl: (url) => {
        try {
          const opener = access as InstitutionAccess & { openUrl?: (value: string) => void };
          if (opener.openUrl) opener.openUrl(url);
          else z.launchURL?.(url);
        } catch {
          // 打开失败不影响主流程。
        }
      },
      // 取消必须立即生效：窗口点「取消」时直接回调，不再只靠轮询去捞 id。
      onCancelRow: (id) => cancelRowRequest?.(id),
      // 整体「取消」立刻中止任务（等待外部浏览器/收尾阶段也能马上停）。
      onCancelAll: () => run.abort(),
    });
    const stopFiler = registerCollectionFiler();
    const ctx = context(`paper-enricher-find-file-${Date.now()}`, run.signal);
    /** 本次任务的启动时间：下载目录里只有晚于它的 PDF 才算“本次下载”。 */
    const scanStartedAt = Date.now();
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

    // 等待外部浏览器的条目：id -> 基线与 ref；`opened` 表示浏览器已经打开（排队中的还没开）
    const pending = new Map<number, { item: RuntimeItem; baseline: number; since?: number; opened?: boolean }>();
    /** 已经打开外部浏览器的条目 id：完成判定只查这些，排队中的不查库（几百条时也不拖慢）。 */
    const openedExternal = new Set<number>();

    /** 网页门禁的 Promise 信号量：名额未满立即放行，满额时等 finish/取消唤醒。 */
    const slotWaiters: Array<() => void> = [];
    const wakeSlots = (force = false): void => {
      while (slotWaiters.length && (force || openedExternal.size < externalConcurrency)) slotWaiters.shift()?.();
    };
    const waitForSlot = (): Promise<void> => new Promise((resolve) => {
      if (run.signal.aborted || openedExternal.size < externalConcurrency) {
        resolve();
        return;
      }
      slotWaiters.push(resolve);
    });

    /** 收尾时等 pending 清空（由完成/取消事件唤醒，不靠定时轮询）。 */
    const pendingWaiters: Array<() => void> = [];
    const wakePending = (force = false): void => {
      if (!force && pending.size > 0) return;
      while (pendingWaiters.length) pendingWaiters.shift()?.();
    };
    const waitPendingEmpty = (): Promise<void> => new Promise((resolve) => {
      if (run.signal.aborted || pending.size === 0) {
        resolve();
        return;
      }
      pendingWaiters.push(resolve);
    });
    run.signal.addEventListener('abort', () => {
      wakeSlots(true);
      wakePending(true);
    }, { once: true });
    const queuedExternal = new Set<number>();
    const externalConcurrency = Math.max(1, Math.min(10, Math.round(access.externalConcurrency?.() ?? 3)));
    const externalTimeoutMs = (() => {
      const raw = readJsonPref<unknown>(prefAccess, 'fulltext.externalTimeoutMs', 5 * 60 * 1000);
      const value = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(value) && value >= 1000 ? value : 5 * 60 * 1000;
    })();
    const externalQueue = new ExternalFulltextQueue(externalConcurrency);
    const cancelled = new Set<number>();
    const blacklist = createFulltextBlacklist(prefAccess);
    const importedFiles = new Set<string>();

    /** 轻量运行日志：排查“下载了但没反应”时可直接看数据目录下的 fulltext-run.log。 */
    const runLogLines: string[] = [];
    const dataDir = z.DataDirectory?.dir ?? '';
    const sep = dataDir.includes('\\') ? '\\' : '/';
    const runLogDir = dataDir ? `${dataDir}${dataDir.endsWith(sep) ? '' : sep}paper-enricher` : '';
    const runLogPath = runLogDir ? `${runLogDir}${sep}fulltext-run.log` : null;
    const appendRunLog = (event: string, fields: Record<string, unknown> = {}): void => {
      try {
        if (!runLogPath) return;
        runLogLines.push(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
        if (runLogLines.length > 500) runLogLines.splice(0, runLogLines.length - 500);
        const text = runLogLines.join('\n');
        const file = (z as unknown as { File?: { putContentsAsync?(path: string, text: string): Promise<unknown>; createDirectoryIfMissingAsync?(path: string): Promise<unknown> } }).File;
        const globals = globalThis as unknown as { IOUtils?: { writeUTF8?(path: string, text: string): Promise<unknown>; makeDirectory?(path: string): Promise<unknown> } };
        void (async () => {
          try {
            await file?.createDirectoryIfMissingAsync?.(runLogDir);
            if (file?.putContentsAsync) {
              await file.putContentsAsync(runLogPath, text);
              return;
            }
            await globals.IOUtils?.makeDirectory?.(runLogDir);
            await globals.IOUtils?.writeUTF8?.(runLogPath, text);
          } catch {
            // 日志失败不影响主流程。
          }
        })();
      } catch {
        // 日志失败不影响主流程。
      }
    };
    const shortName = (file: string): string => String(file).split(/[\\/]/).pop() ?? String(file);
    appendRunLog('run_start', {
      items: journals.length,
      concurrency: externalConcurrency,
      downloadEnabled,
      downloadDir,
    });

    /** 行内「取消」：立即结束该条、从等待队列移除，并记进手动取消黑名单。 */
    const cancelItem = (id: number): void => {
      const target = journals.find((entry) => entry.id === id);
      if (target) blacklist.add({ libraryId: target.libraryID, itemKey: target.key });
      appendRunLog('cancel_row', { id, itemKey: target?.key ?? null });
      if (cancelled.has(id) && !pending.has(id)) return;
      cancelled.add(id);
      dialog.updateRow(id, 'failed', '已取消');
      pending.delete(id);
      openedExternal.delete(id);
      externalQueue.finish(String(id));
      queuedExternal.delete(id);
      wakeSlots();
      wakePending();
    };
    cancelRowRequest = cancelItem;

    /** 等待中的行拿到 PDF：标成已完成并释放外部名额。 */
    const completePending = (id: number, reason: string): void => {
      const entry = pending.get(id);
      if (!entry) return;
      appendRunLog('complete', { id, itemKey: entry.item.key, reason });
      blacklist.remove({ libraryId: entry.item.libraryID, itemKey: entry.item.key });
      dialog.updateRow(id, 'ok', '已完成');
      pending.delete(id);
      openedExternal.delete(id);
      externalQueue.finish(String(id));
      queuedExternal.delete(id);
      wakeSlots();
      wakePending();
    };

    /** PDF 归位到某个条目后，立刻完成对应的等待行（不用等下一轮轮询）。 */
    const completePendingForTarget = (target: { libraryId: number; itemKey: string }): void => {
      for (const id of [...pending.keys()]) {
        const entry = pending.get(id);
        if (!entry) continue;
        if (entry.item.libraryID === target.libraryId && entry.item.key === target.itemKey) {
          completePending(id, '已归位 PDF');
        }
      }
    };

    /** 写入失败黑名单：下次勾选「跳过此前失败项目」时不再浪费时间。 */
    const recordFailure = (item: RuntimeItem, reason: string): void => {
      blacklist.add({ libraryId: item.libraryID, itemKey: item.key }, reason);
      appendRunLog('failed_item', { id: item.id, itemKey: item.key, reason });
    };

    /** 取走所有已登记的取消 id（即时回调之外的轮询兜底）。 */
    const drainCancels = (): void => {
      for (let guard = 0; guard < 100; guard += 1) {
        const id = dialog.takeCancelled();
        if (id === null) return;
        cancelItem(id);
      }
    };

    /** 本次运行内已导入的下载文件去重键（去副本后缀的文件名 + 大小）。 */
    const importedDownloads = new Set<string>();

    /** 下载文件去重键：去掉“ (1)”这类副本后缀的文件名 + 大小。 */
    const downloadKey = async (file: string): Promise<string | null> => {
      try {
        const api = z as unknown as { IOUtils?: { stat?(path: string): Promise<{ size?: number }> } };
        const normalized = shortName(file).replace(/\s*\(\d+\)(?=\.[^.]+$)/, '').trim();
        let size = 0;
        try {
          size = (await api.IOUtils?.stat?.(file))?.size ?? 0;
        } catch {
          size = 0;
        }
        return `${normalized}|${size}`;
      } catch {
        return null;
      }
    };
    /** 只判断，不记录：导入失败的文件不该被当成“已处理”。 */
    const isDuplicateDownload = async (file: string): Promise<boolean> => {
      const key = await downloadKey(file);
      return key !== null && importedDownloads.has(key);
    };
    const rememberDownload = async (file: string): Promise<void> => {
      const key = await downloadKey(file);
      if (key) importedDownloads.add(key);
    };

    /** 扫下载目录：把本次任务启动后新写入、尚未导入的 PDF 全部导入并归位。 */
    const importDownloads = async (): Promise<void> => {
      if (!downloadEnabled || !downloadDir || pending.size === 0) return;
      // 本次任务里的条目优先接住同 DOI 的下载；没有同 DOI 条目时才按最早入库的条目归位。
      const preferredIds = new Set<number>([...pending.keys(), ...journals.map((item) => item.id)]);
      const found = await listNewPdfs(downloadDir, scanStartedAt);
      let handled = 0;
      for (const entry of found) {
        if (handled >= 10) break;
        if (importedFiles.has(entry.file)) continue;
        importedFiles.add(entry.file);
        if (await isDuplicateDownload(entry.file)) continue;
        const created = await importPdfToLibrary(entry.file);
        appendRunLog('import', { file: entry.file, attachmentId: created?.id ?? null });
        if (!created) continue;
        // 先用 PDF 正文里的 DOI 直接归位到已有条目：不新建条目，也就不会触发重复条目插件
        // 的“保留新条目”自动合并（否则原条目会被合并进新条目、进回收站）。
        const byDoi = await adoptDownloadByTextDoi(z, created, {
          preferredIds,
          onAdoptTarget: completePendingForTarget,
        });
        appendRunLog('adopt_doi', { file: entry.file, outcome: byDoi });
        if (byDoi === 'unknown') {
          await recognizePdfMetadata(created);
          // 识别出的副本可能是文库里已有条目的重复：并回已有条目（或丢弃重复下载），
          // 不能再留一份独立副本，否则原条目永远等不到新 PDF，进度窗口会一直卡住。
          const outcome = await adoptRecognizedDownload(z, created, {
            preferredIds,
            onAdoptTarget: completePendingForTarget,
          });
          appendRunLog('adopt_recognized', { file: entry.file, outcome });
          if (outcome !== 'none') {
            stagingIds.delete(created.id);
          } else {
            dialog.note(`已下载「${shortName(entry.file)}」，但没能自动归位：可在「全文待合并」里手动合并`);
          }
        } else {
          stagingIds.delete(created.id);
          if (byDoi === 'dropped') {
            dialog.note(`「${shortName(entry.file)}」文库里已有同篇 PDF，已忽略重复下载`);
          }
        }
        await rememberDownload(entry.file);
        handled += 1;
      }
    };

    /** 复查已打开的行是否已经拿到 PDF（Notifier 事件触发 + 5 秒兜底轮询共用）。 */
    const checkPendingCompletion = async (): Promise<void> => {
      for (const id of [...openedExternal]) {
        if (cancelled.has(id)) {
          dialog.updateRow(id, 'failed', '已取消');
          pending.delete(id);
          openedExternal.delete(id);
          wakeSlots();
          wakePending();
          continue;
        }
        const entry = pending.get(id);
        if (!entry) {
          openedExternal.delete(id);
          wakeSlots();
          continue;
        }
        // 条目自己已经有 PDF：立刻算完成（不依赖基线，避免“下载后一直不完成”）。
        const own = await countPdfAttachments(z, entry.item);
        if (own > 0) {
          try { await clearStagingItem(entry.item); } catch { }
          completePending(id, '条目已有 PDF');
          continue;
        }
        // 按同一 DOI 的整篇文献统计：识别出的副本、或已被合并到别的条目时也能看到新 PDF。
        const pdfs = await countWorkPdfs(z, entry.item);
        if (pdfs > entry.baseline) {
          // 合并成功：清掉可能被并入原条目的「待合并」标签，虚拟收藏夹只保留未合并的。
          try { await clearStagingItem(entry.item); } catch { }
          completePending(id, '同 DOI 文献出现新 PDF');
          continue;
        }
        // 打开浏览器后长时间没检测到 PDF：判失败并记黑名单（下次勾选「跳过此前失败项目」直接跳过），
        // 同时释放名额，避免整轮运行一直卡在这一条上。
        if (entry.since && Date.now() - entry.since > externalTimeoutMs) {
          dialog.updateRow(id, 'failed', '超时未检测到 PDF');
          recordFailure(entry.item, 'timeout');
          pending.delete(id);
          openedExternal.delete(id);
          externalQueue.finish(String(id));
          queuedExternal.delete(id);
          wakeSlots();
          wakePending();
          continue;
        }
        // 下载目录缺失时提示；已打开浏览器的行保持「已在浏览器打开」。
        if (downloadEnabled && !downloadDir) {
          dialog.updateRow(id, 'pending', '未设置下载目录');
        }
      }
    };

    /** 兜底轮询：事件漏收时每 5 秒扫一次（下载目录 + 完成复查）；同一时刻只跑一次。 */
    let pollInFlight = false;
    const pollPending = async (): Promise<void> => {
      if (pollInFlight) return;
      pollInFlight = true;
      try {
        await importDownloads();
        await checkPendingCompletion();
      } finally {
        pollInFlight = false;
      }
    };

    /** 事件触发：Zotero 条目新增/修改/移入回收站时，马上复查等待中的行（50ms 合并）。 */
    let eventDebounce: ReturnType<typeof setTimeout> | null = null;
    const scheduleEventCheck = (): void => {
      if (eventDebounce) return;
      eventDebounce = setTimeout(() => {
        eventDebounce = null;
        void checkPendingCompletion().catch(() => undefined);
      }, 50) as unknown as ReturnType<typeof setTimeout>;
      (eventDebounce as unknown as { unref?: () => void }).unref?.();
    };
    const startNotifier = (): (() => void) => {
      const notifier = (z as unknown as {
        Notifier?: { registerObserver?(observer: unknown, types: string[]): unknown; unregisterObserver?(observer: unknown): void };
      }).Notifier;
      if (!notifier?.registerObserver) return () => undefined;
      const observer = {
        notify: (_event: string, type: string): void => {
          if (type === 'item') scheduleEventCheck();
        },
      };
      try {
        notifier.registerObserver(observer, ['item']);
      } catch {
        return () => undefined;
      }
      return () => {
        try {
          notifier.unregisterObserver?.(observer);
        } catch {
          // 注销失败无碍。
        }
      };
    };
    /** 兜底轮询（5 秒）；事件没覆盖到的路径由它扫尾。 */
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;
    const startFallbackPoll = (): void => {
      fallbackTimer = setInterval(() => {
        if (run.signal.aborted) return;
        void pollPending().then(drainCancels).catch(() => undefined);
      }, 5000) as unknown as ReturnType<typeof setInterval>;
      (fallbackTimer as unknown as { unref?: () => void }).unref?.();
    };

    const stopNotifier = startNotifier();
    startFallbackPoll();
    active = (async () => {
      for (const item of journals) {
      const doi = String(item.getField('DOI') ?? '').trim();
      dialog.addRow({
        id: item.id,
        label: String(item.getField('title') ?? ''),
        ...(doi ? { url: `https://doi.org/${doi}` } : {}),
      });
    }
      for (const [index, item] of journals.entries()) {
        if (run.signal.aborted) break;
        await pollPending();
        drainCancels();
        if (cancelled.has(item.id)) continue;
        if (dialog.isCancelled()) { run.abort(); break; }
        // 「跳过失败项目」勾选时才跳过黑名单；不勾选就照旧完整扫描。
        if (dialog.skipFailed() && blacklist.has({ libraryId: item.libraryID, itemKey: item.key })) {
          dialog.updateRow(item.id, 'skipped', '已跳过');
          appendRunLog('skip_blacklist', { id: item.id, itemKey: item.key });
          continue;
        }
        // 条目自己已经有 PDF：直接完成，不排队、不占浏览器名额（有 PDF 就直接跳过）。
        if ((await countPdfAttachments(z, item)) > 0) {
          try { await clearStagingItem(item); } catch { }
          blacklist.remove({ libraryId: item.libraryID, itemKey: item.key });
          dialog.updateRow(item.id, 'ok', '已完成');
          appendRunLog('complete', { id: item.id, itemKey: item.key, reason: 'local_pdf' });
          continue;
        }
        // 网页门禁：名额满额时 await 信号量，由完成/取消事件直接唤醒（没有定时轮询）。
        await waitForSlot();
        drainCancels();
        if (run.signal.aborted) break;
        if (cancelled.has(item.id)) continue;
        // 没有 DOI：直接判失败，不打开浏览器、不占外部名额（中文文献需手动检索）。
        const doi = String(item.getField('DOI') ?? '').trim();
        // 中文库自有 DOI（未在 doi.org 注册）无法解析：直接失败，不开浏览器、不占名额。
        const nativeCnDoi = /^10\.(?:3969|16445|11975|11884|7524|11973|12060|16798|13245)\//i.test(doi);
        if (!doi || nativeCnDoi) {
          dialog.updateRow(item.id, 'failed', nativeCnDoi ? 'DOI不支持' : '无DOI');
          recordFailure(item, nativeCnDoi ? 'native_cn_doi' : 'no_doi');
          continue;
        }
        // 先确认 DOI 在 doi.org 真的能解析：解析失败的直接记黑名单，不再开浏览器浪费时间。
        if (doiCheck) {
          let resolution: DoiResolution | null = null;
          try {
            resolution = await doiCheck(doi, ctx.signal);
          } catch {
            resolution = null;
          }
          if (resolution && (resolution.status === 'invalid' || resolution.status === 'not_found')) {
            const reason = resolution.status === 'not_found' ? 'doi_not_found' : 'doi_invalid';
            dialog.updateRow(item.id, 'failed', '无DOI');
            recordFailure(item, reason);
            appendRunLog('doi_unresolved', { id: item.id, itemKey: item.key, doi, status: resolution.status });
            continue;
          }
        }
        const baseline = await countWorkPdfs(z, item);
        dialog.updateRow(item.id, 'pending', '正在处理');
        // 外部 open 只在这里登记；内部尚未结束的条目不占外部名额。
        const applyResult = (result: { ok?: boolean; pending?: boolean; externalUrl?: string; message?: string }): void => {
          // 已取消或已中止的条目，迟到的结果一律忽略（不能再去打开网页）。
          if (run.signal.aborted || cancelled.has(item.id)) return;
          appendRunLog('ensure_result', {
            id: item.id,
            itemKey: item.key,
            ok: result.ok === true,
            external: Boolean(result.externalUrl),
            pending: result.pending === true,
            message: result.message ?? '',
          });
          if (result.ok === true) {
            // 已经拿到全文，从手动取消黑名单里移除。
            blacklist.remove({ libraryId: item.libraryID, itemKey: item.key });
            dialog.updateRow(item.id, 'ok', '已完成');
            externalQueue.finish(String(item.id));
            pending.delete(item.id);
            openedExternal.delete(item.id);
            return;
          }
          if (result.externalUrl) {
            dialog.updateRow(item.id, 'pending', '等待浏览器');
            pending.set(item.id, { item, baseline, since: Date.now(), opened: false });
            queuedExternal.add(item.id);
            externalQueue.enqueue(String(item.id), () => {
              // 排队期间被取消：不打开浏览器。
              if (cancelled.has(item.id) || run.signal.aborted) {
                pending.delete(item.id);
                openedExternal.delete(item.id);
                externalQueue.finish(String(item.id));
                return;
              }
              void (async () => {
                // 排队/等待期间可能已经检测到这篇的 PDF：打开前再确认一次，避免多余打开浏览器。
                try {
                  if ((await countPdfAttachments(z, item)) > 0) {
                    appendRunLog('queue_open_skipped', { id: item.id, itemKey: item.key, reason: 'pdf_detected' });
                    completePending(item.id, '打开前已检测到 PDF');
                    return;
                  }
                } catch {
                  // 检查失败就按原逻辑打开。
                }
                try {
                  const opener = access as InstitutionAccess & { openUrl?: (url: string) => void };
                  if (!opener.openUrl) throw Error('外部浏览器打开通道不可用');
                  opener.openUrl(result.externalUrl!);
                  const entry = pending.get(item.id);
                  if (entry) entry.opened = true;
                  openedExternal.add(item.id);
                  appendRunLog('queue_open', { id: item.id, itemKey: item.key, opened: openedExternal.size });
                  dialog.updateRow(item.id, 'pending', '已在浏览器打开');
                } catch {
                  dialog.updateRow(item.id, 'failed', '浏览器打开失败');
                  recordFailure(item, 'open_failed');
                  pending.delete(item.id);
                  openedExternal.delete(item.id);
                  externalQueue.finish(String(item.id));
                }
              })();
            });
            return;
          }
          // 真正失败：不占用外部名额，并记进失败黑名单供下次跳过。
          dialog.updateRow(item.id, 'failed', '未知原因');
          recordFailure(item, 'ensure_failed');
          pending.delete(item.id);
          openedExternal.delete(item.id);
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
            new Promise((resolve) => {
              const timer = setTimeout(() => resolve({ __timeout: true }), 15000) as unknown as { unref?: () => void };
              timer.unref?.();
            }),
          ]);
          if ((raced as { __timeout?: boolean }).__timeout) {
            dialog.updateRow(item.id, 'pending', '正在处理');
            void ensureCall.then(applyResult).catch(() => {
              if (run.signal.aborted) return;
              dialog.updateRow(item.id, 'failed', '未知原因');
              recordFailure(item, 'ensure_error');
            });
          } else {
            applyResult(raced as { ok?: boolean; pending?: boolean; externalUrl?: string });
          }
        } catch {
          if (run.signal.aborted) continue;
          dialog.updateRow(item.id, 'failed', '未知原因');
          recordFailure(item, 'ensure_error');
        }
      }
      // 收尾：等所有外部条目结束（PDF 完成 / 取消）。完成由事件或 5 秒兜底轮询触发。
      while (pending.size > 0 && !run.signal.aborted) {
        if (dialog.isCancelled()) { run.abort(); break; }
        await waitPendingEmpty();
      }
      // 结束后清掉“已合并但还带标签”的残留（附件已有父条目即视为已合并）。
      try { await clearMergedStagingTags(z); } catch { }
      appendRunLog('run_end', { aborted: run.signal.aborted, pendingLeft: pending.size });
      dialog.finish();
      const others = items.filter((item) => !journals.includes(item));
      if (others.length && !run.signal.aborted) await original.call(this, others);
    })();
    try {
      return await active;
    } finally {
      stopNotifier();
      if (fallbackTimer) {
        clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
      if (eventDebounce) {
        clearTimeout(eventDebounce);
        eventDebounce = null;
      }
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
