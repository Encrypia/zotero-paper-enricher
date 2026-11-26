import type { JobContext } from '../../contracts/jobs.js';
import type { InstitutionAccess } from '../../ui/institution-access.js';
import type { RuntimeItem, RuntimeZotero } from '../runtime.js';
import { isSupportedItemType } from '../item-route.js';
import { openProgressWindow, type ProgressHandle } from './progress-dialog.js';
import { ExternalFulltextQueue } from './external-fulltext-queue.js';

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

  /** 取文件系统模块（Zotero 7 的 ES module 形式）。 */
  const fsModules = (): { PU: { join(...p: string[]): string; homeDir?: string } | null; IO: { getChildren(p: string): Promise<string[]>; stat(p: string): Promise<{ lastModified?: number }>; readUTF8(p: string): Promise<string> } | null; ENV: { get(n: string): string | null } | null } => {
    const g = globalThis as unknown as {
      PathUtils?: never;
      ChromeUtils?: { importESModule?(url: string): Record<string, unknown> };
      Services?: { env?: { get(n: string): string | null } };
    };
    const load = (url: string): Record<string, unknown> => {
      try { return g.ChromeUtils?.importESModule?.(url) ?? {}; } catch { return {}; }
    };
    const pu = load('resource://gre/modules/PathUtils.sys.mjs') as { PathUtils?: never };
    const io = load('resource://gre/modules/IOUtils.sys.mjs') as { IOUtils?: never };
    return {
      PU: (pu as { PathUtils?: never }).PathUtils as never,
      IO: (io as { IOUtils?: never }).IOUtils as never,
      ENV: g.Services?.env ?? null,
    };
  };

  /** 浏览器下载目录（Chrome/Edge 配置 + 常见默认目录）。 */
  const downloadDirs = async (): Promise<string[]> => {
    try {
      const { PU, IO, ENV } = fsModules();
      if (!IO) return [];
      const sep = '\\';
      const join = PU?.join?.bind(PU) ?? ((...parts: string[]) => parts.filter(Boolean).join(sep));
      const localAppData = ENV?.get?.('LOCALAPPDATA') ?? '';
      const profile = ENV?.get?.('USERPROFILE') ?? PU?.homeDir ?? '';
      const dirs: string[] = [];
      const prefsFiles: string[] = [];
      for (const browser of [
        ['Microsoft', 'Edge', 'User Data'],
        ['Google', 'Chrome', 'User Data'],
      ]) {
        for (const name of ['Default', 'Profile 1', 'Profile 2']) {
          prefsFiles.push(join(localAppData, ...browser, name, 'Preferences'));
        }
      }
      for (const file of prefsFiles) {
        try {
          const parsed = JSON.parse(await IO.readUTF8(file)) as { download?: { default_directory?: string }; savefile?: { default_directory?: string } };
          const dir = parsed.download?.default_directory ?? parsed.savefile?.default_directory;
          if (dir && !dirs.includes(dir)) dirs.push(dir);
        } catch { }
      }
      for (const name of ['Downloads', '下载']) {
        const dir = join(profile, name);
        if (dir && !dirs.includes(dir)) dirs.push(dir);
      }
      return dirs;
    } catch { return []; }
  };

  /** 交接开始之后新出现（或名称匹配标题）的 PDF。 */
  const scanNewDownloads = async (since: number, title: string): Promise<{ file: string; time: number } | null> => {
    try {
      const { IO } = fsModules();
      if (!IO) return null;
      const tokens = String(title).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').split(' ').filter(w => w.length >= 4).slice(0, 6);
      const need = Math.max(2, Math.ceil(tokens.length * 0.6));
      let best: { file: string; time: number } | null = null;
      for (const dir of await downloadDirs()) {
        let names: string[] = [];
        try { names = await IO.getChildren(dir); } catch { continue; }
        for (const name of names) {
          if (!/\.pdf$/i.test(name)) continue;
          let time = 0;
          try { time = (await IO.stat(name)).lastModified ?? 0; } catch { continue; }
          const base = String(name).split(/[\\/]/).pop() ?? '';
          const hits = tokens.filter(t => base.toLowerCase().includes(t)).length;
          const matched = tokens.length > 0 && hits >= need;
          if (!matched && time <= since) continue;
          if (!best || time > best.time) best = { file: name, time };
        }
      }
      return best;
    } catch { return null; }
  };

  /** 用 Zotero 自己的导入 API 把 PDF 挂到条目。 */
  const importPdfToItem = async (item: RuntimeItem, file: string): Promise<boolean> => {
    try {
      const api = z as unknown as {
        Attachments?: { importFromFile?(options: Record<string, unknown>): Promise<unknown> };
        File?: { pathToFile?(path: string): unknown };
      };
      const target = api.File?.pathToFile?.(file) ?? file;
      await api.Attachments?.importFromFile?.({ file: target, parentItemID: item.id, libraryID: item.libraryID });
      return true;
    } catch { return false; }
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

    // 等待外部浏览器的条目：id -> 基线与 ref
    const pending = new Map<number, { item: RuntimeItem; baseline: number; since?: number }>();
    const queuedExternal = new Set<number>();
    const externalQueue = new ExternalFulltextQueue(3);
    const cancelled = new Set<number>();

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
        // 下载文件：只有“当前仅此一条在等”时归属才明确，才自动挂接。
        if (pending.size === 1) {
          const found = await scanNewDownloads(entry.since ?? 0, String(entry.item.getField('title') ?? ''));
          if (found && (await importPdfToItem(entry.item, found.file))) {
            dialog.updateRow(id, 'ok', '已完成');
            pending.delete(id);
            externalQueue.finish(String(id));
            queuedExternal.delete(id);
          }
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
