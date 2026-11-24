import type { JobContext } from '../../contracts/jobs.js';
import type { InstitutionAccess } from '../../ui/institution-access.js';
import type { RuntimeItem, RuntimeZotero } from '../runtime.js';
import { isSupportedItemType } from '../item-route.js';
import { cnSearchTargets } from '../cn-library.js';
import { openProgressWindow, type ProgressHandle } from './progress-dialog.js';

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

  /** 打开系统浏览器（多通道，返回是否成功）。 */
  const openExternalUrl = (url: string): boolean => {
    try {
      (access as unknown as { openUrl?: (value: string) => void }).openUrl?.(url);
      return true;
    } catch {
      // 继续尝试下一条通道。
    }
    try {
      const launch = (z as unknown as { launchURL?: (value: string) => void }).launchURL;
      if (launch) {
        launch.call(z, url);
        return true;
      }
    } catch {
      // 继续。
    }
    try {
      const win = (z as unknown as { getMainWindow?: () => { openLinkIn?: (u: string) => void } | null }).getMainWindow?.();
      win?.openLinkIn?.(url);
      return true;
    } catch {
      return false;
    }
  };

  /** 取 PathUtils / IOUtils / Services（Zotero 7+ 的 ES module 形式）。 */
  const loadFsModules = (): {
    PU: { join(...p: string[]): string; homeDir?: string } | null;
    IO: { getChildren(p: string): Promise<string[]>; stat(p: string): Promise<{ lastModified?: number }>; readUTF8(p: string): Promise<string> } | null;
    ENV: { get(name: string): string | null } | null;
  } => {
    const g = globalThis as unknown as {
      PathUtils?: { join(...p: string[]): string; homeDir?: string };
      IOUtils?: { getChildren(p: string): Promise<string[]>; stat(p: string): Promise<{ lastModified?: number }>; readUTF8(p: string): Promise<string> };
      Services?: { env?: { get(name: string): string | null } };
      ChromeUtils?: { importESModule?(url: string): Record<string, unknown> };
    };
    const load = (url: string): Record<string, unknown> => {
      try {
        return g.ChromeUtils?.importESModule?.(url) ?? {};
      } catch {
        return {};
      }
    };
    const puModule = load('resource://gre/modules/PathUtils.sys.mjs');
    const ioModule = load('resource://gre/modules/IOUtils.sys.mjs');
    const PU = (g.PathUtils ?? (puModule as { PathUtils?: never }).PathUtils ?? null) as
      | { join(...p: string[]): string; homeDir?: string }
      | null;
    const IO = (g.IOUtils ?? (ioModule as { IOUtils?: never }).IOUtils ?? null) as
      | { getChildren(p: string): Promise<string[]>; stat(p: string): Promise<{ lastModified?: number }>; readUTF8(p: string): Promise<string> }
      | null;
    return { PU, IO, ENV: g.Services?.env ?? null };
  };

  /** 诊断日志：写 <dataDir>/paper-enricher/cst-trace.log。 */
  const menuTraceLines: string[] = [];
  const menuTrace = (message: string): void => {
    try {
      const api = z as unknown as {
        DataDirectory?: { dir?: string };
        PathUtils?: { join(...parts: string[]): string };
        File?: { putContentsAsync?(path: string, contents: string): Promise<unknown> };
      };
      const dir = api.DataDirectory?.dir;
      const put = api.File?.putContentsAsync;
      if (!dir || !put) return;
      menuTraceLines.push(`${new Date().toISOString()} ${message}`);
      while (menuTraceLines.length > 400) menuTraceLines.shift();
      const join = api.PathUtils?.join ?? ((...parts: string[]) => parts.join('/'));
      const file = join(dir, 'paper-enricher', 'cst-trace.log');
      void put.call(api.File, file, menuTraceLines.join('\n')).catch(() => undefined);
    } catch {
      // 日志失败不影响流程。
    }
  };

  /** 候选下载目录：浏览器配置里的目录 + 常见默认目录。 */
  const downloadDirs = async (): Promise<string[]> => {
    try {
      const { PU, IO, ENV } = loadFsModules();
      if (!IO) return [];
      const sep = '\\';
      const join = PU?.join?.bind(PU) ?? ((...parts: string[]) => parts.filter(Boolean).join(sep));
      const localAppData = ENV?.get?.('LOCALAPPDATA') ?? '';
      const userProfile = ENV?.get?.('USERPROFILE') ?? PU?.homeDir ?? '';
      const dirs: string[] = [];
      const profiles = [
        ['Microsoft', 'Edge', 'User Data'],
        ['Google', 'Chrome', 'User Data'],
        ['BraveSoftware', 'Brave-Browser', 'User Data'],
        ['Vivaldi', 'User Data'],
      ];
      const roots: string[] = [];
      for (const parts of profiles) {
        for (const profile of ['Default', 'Profile 1', 'Profile 2']) {
          roots.push(join?.(localAppData, ...parts, profile, 'Preferences') ?? '');
        }
      }
      for (const file of roots) {
        if (!file) continue;
        try {
          const raw = await IO.readUTF8(file);
          const parsed = JSON.parse(raw) as {
            download?: { default_directory?: string };
            savefile?: { default_directory?: string };
          };
          const dir = parsed.download?.default_directory ?? parsed.savefile?.default_directory;
          if (dir && !dirs.includes(dir)) dirs.push(dir);
        } catch {
          // 浏览器未安装或无权限。
        }
      }
      // 2) 兜底
      const home = userProfile;
      for (const name of ['Downloads', '下载']) {
        const dir = join?.(home, name) ?? '';
        if (dir && !dirs.includes(dir)) dirs.push(dir);
      }
      return dirs;
    } catch {
      return [];
    }
  };

  /** 最近出现的下载 PDF（mtime 晚于 since）。 */
  const findNewDownload = async (since: number, title: string): Promise<string | null> => {
    try {
      const { IO } = loadFsModules();
      if (!IO) return null;
      menuTrace(`scan dirs=${JSON.stringify(await downloadDirs())} title=${String(title ?? '').slice(0, 40)}`);
      const tokens = String(title ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
        .split(' ')
        .filter((word) => word.length >= 4)
        .slice(0, 6);
      let byTitle: { file: string; time: number } | null = null;
      let best: { file: string; time: number } | null = null;
      for (const dir of await downloadDirs()) {
        try {
          for (const name of await IO.getChildren(dir)) {
            if (!/\.pdf$/i.test(name)) continue;
            const info = await IO.stat(name);
            const time = info.lastModified ?? 0;
            const base = String(name).split(/[\\/]/).pop() ?? '';
            const lower = base.toLowerCase();
            const hits = tokens.filter((token) => lower.includes(token)).length;
            // 标题词命中一半以上即认为就是这篇（允许早就下载好的文件）。
            if (tokens.length > 0 && hits >= Math.ceil(tokens.length / 2)) {
              if (!byTitle || time > byTitle.time) byTitle = { file: name, time };
            }
            if (time > since && (!best || time > best.time)) best = { file: name, time };
          }
        } catch {
          // 目录不存在时跳过。
        }
      }
      menuTrace(`pick=${(byTitle ?? best)?.file ?? 'none'}`);
      return (byTitle ?? best)?.file ?? null;
    } catch {
      return null;
    }
  };

  /** 把下载的 PDF 挂到条目上。 */
  const importDownloadedPdf = async (item: RuntimeItem, file: string): Promise<boolean> => {
    try {
      const api = z as unknown as {
        Attachments?: { importFromFile?(options: Record<string, unknown>): Promise<unknown> };
        File?: { pathToFile?(path: string): unknown };
      };
      const target = api.File?.pathToFile?.(file) ?? file;
      await api.Attachments?.importFromFile?.({
        file: target,
        parentItemID: item.id,
        libraryID: item.libraryID,
      });
      menuTrace(`import ok file=${file}`);
      return true;
    } catch (error) {
      menuTrace(`import failed file=${file} error=${String((error as Error)?.message ?? error)}`);
      return false;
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
    const ctx = context(`paper-enricher-find-file-${Date.now()}`, run.signal);

    // 等待外部浏览器的条目：id -> 基线与 ref
    const pending = new Map<number, { item: RuntimeItem; baseline: number; since?: number }>();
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
          continue;
        }
        // 关联下载：浏览器点了下载 PDF 时，从下载目录取最新的那份挂到该条目。
        // 每轮都把诊断写进行状态，便于用户与开发者直接看到卡在哪。
        try {
          const dirs = await downloadDirs();
          const probe = await findNewDownload(entry.since ?? 0, String(entry.item.getField('title') ?? ''));
          dialog.updateRow(id, 'pending', probe ? '发现下载文件，正在导入…' : `等待下载（目录 ${dirs.length} 个）`);
        } catch {
          dialog.updateRow(id, 'pending', '等待下载（扫描失败）');
        }
        const downloaded = await findNewDownload(entry.since ?? 0, String(entry.item.getField('title') ?? ''));
        if (downloaded && (await importDownloadedPdf(entry.item, downloaded))) {
          dialog.updateRow(id, 'ok', '已完成');
          pending.delete(id);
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
        }
        if (cancelled.has(item.id)) continue;
        if (dialog.isCancelled()) { run.abort(); break; }
        // 外部页签上限 3：占满时等其中一条结束
        while (pending.size >= 3) {
          if (run.signal.aborted) break;
          await new Promise((resolve) => setTimeout(resolve, 1000));
          await pollPending();
          const again = dialog.takeCancelled();
          if (again !== null) { cancelled.add(again); dialog.updateRow(again, 'failed', '已取消'); pending.delete(again); }
        }
        if (cancelled.has(item.id)) continue;
        if (run.signal.aborted) break;
        // 没有 DOI：中文文献改走 CNKI/万方检索页，其它直接失败。
        const doi = String(item.getField('DOI') ?? '').trim();
        if (!doi) {
          const title = String(item.getField('title') ?? '').trim();
          const targets = /[\u4e00-\u9fff]/.test(title)
            ? cnSearchTargets({
                title,
                journalTitle: String(item.getField('publicationTitle') ?? ''),
                year: Number(item.getField('date')?.slice(0, 4)) || null,
              })
            : [];
          if (targets.length === 0) {
            dialog.updateRow(item.id, 'failed', '');
            continue;
          }
          if (!openExternalUrl(targets[0]!.url)) {
            dialog.updateRow(item.id, 'failed', '');
            continue;
          }
          dialog.updateRow(item.id, 'pending', '已在外部浏览器打开');
          pending.set(item.id, { item, baseline: await countPdfs(item), since: Date.now() });
          continue;
        }
        const baseline = await countPdfs(item);
        dialog.updateRow(item.id, 'pending', '正在处理');
        try {
          // ensure() 内部可能长时间阻塞；给它 15 秒上限，超时按“等待外部”处理。
          const result = (await Promise.race([
            ensure(
              { libraryId: item.libraryID, itemKey: item.key },
              ctx,
              { number: index + 1, total: journals.length },
            ),
            new Promise((resolve) => setTimeout(() => resolve({ ok: false, pending: true }), 15000)),
          ])) as { ok?: boolean; pending?: boolean };
          if (result.ok === true) {
            dialog.updateRow(item.id, 'ok', '已完成');
          } else {
            // 没拿到 PDF 的条目继续等待：可能是你在浏览器里手动下载了。
            dialog.updateRow(item.id, 'pending', result.pending === true ? '已在外部浏览器打开' : '正在处理');
            pending.set(item.id, { item, baseline, since: Date.now() });
          }
        } catch {
          if (!run.signal.aborted) dialog.updateRow(item.id, 'failed', '');
        }
      }
      // 收尾：继续等未完成的外部条目
      while (pending.size > 0 && !run.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await pollPending();
        const again = dialog.takeCancelled();
        if (again !== null) { cancelled.add(again); dialog.updateRow(again, 'failed', '已取消'); pending.delete(again); }
      }
      dialog.finish();
      const others = items.filter((item) => !journals.includes(item));
      if (others.length && !run.signal.aborted) await original.call(this, others);
    })();
    try {
      return await active;
    } finally {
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
