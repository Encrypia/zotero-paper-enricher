import assert from 'node:assert/strict';
import test from 'node:test';
import { bindNativeFulltextMenu } from '../../src/app/adapters/native-fulltext-menu.js';
import { BLACKLIST_PREF, SKIP_FAILED_PREF, createFulltextBlacklist, writeSkipFailed } from '../../src/app/adapters/fulltext-blacklist.js';
import { createMemoryPrefAccess, readJsonPref } from '../../src/app/adapters/prefs.js';
import type { JobContext } from '../../src/contracts/jobs.js';
import type { RuntimeItem, RuntimeZotero } from '../../src/app/runtime.js';
import type { InstitutionAccess } from '../../src/ui/institution-access.js';
import type { ProgressArgs } from '../../src/app/windows/progress.js';

function journalItem(id: number, key: string): RuntimeItem {
  return {
    id,
    key,
    libraryID: 1,
    itemType: 'journalArticle',
    deleted: false,
    getField: (field: string) => (field === 'DOI' ? `10.1000/${key.toLowerCase()}` : key),
    getAttachments: () => [],
    isRegularItem: () => true,
    isAttachment: () => false,
    saveTx: async () => id,
    getTags: () => [],
    addTag: () => true,
    removeTag: () => {},
    fileExists: async () => false,
    getCollections: () => [],
  } as unknown as RuntimeItem;
}

interface Harness {
  zotero: RuntimeZotero;
  access: InstitutionAccess;
  prefs: ReturnType<typeof createMemoryPrefAccess>;
  progress(): ProgressArgs | null;
  ensureCalls(): number;
  opened(): string[];
  /** 模拟“下载归位/手动合并后条目多出 PDF”。 */
  addPdf(itemKey: string): void;
}

function harness(mode: 'ok' | 'external', options: { concurrency?: number } = {}): Harness {
  let captured: ProgressArgs | null = null;
  let ensureCalls = 0;
  const opened: string[] = [];
  const pdfs = new Map<string, Set<number>>();
  let nextPdfId = 9000;
  const attachments: { addAvailableFiles?: (items: RuntimeItem[], options?: unknown) => Promise<unknown> } = {
    addAvailableFiles: async () => undefined,
  };
  const zotero = {
    getMainWindow: () => ({
      openDialog: (_url: string, _name: string, _features: string, args: ProgressArgs) => {
        captured = args;
        return { close: () => undefined };
      },
    }),
    // 下载检测关闭，避免测试里真的去扫下载目录。
    Prefs: {
      get: (key: string, fallback?: unknown) =>
        key === 'extensions.zotero.paper-enricher.fulltext.institution'
          ? JSON.stringify({ provider: 'none', download: { enabled: false, dir: '' } })
          : fallback,
      set: () => undefined,
    },
    Attachments: attachments,
    Items: {
      getByLibraryAndKeyAsync: async (_libraryId: number, key: string) => {
        if (!pdfs.has(key)) return null;
        return {
          key,
          libraryID: 1,
          deleted: false,
          getField: () => '',
          loadDataType: async () => undefined,
          getAttachments: () => [...(pdfs.get(key) ?? [])],
        };
      },
      getAsync: async (_id: number) => ({ deleted: false, attachmentContentType: 'application/pdf' }),
    },
  } as unknown as RuntimeZotero;
  const access = {
    ensureFulltext: async (ref: { libraryId: number; itemKey: string }) => {
      ensureCalls += 1;
      return mode === 'external'
        ? ({ ok: false, added: false, message: '等待外部浏览器', pending: true, externalUrl: `https://example.test/${ref.itemKey}` } as unknown as {
            ok: boolean;
            added: boolean;
            message: string;
          })
        : { ok: true, added: false, message: '已有本地 PDF' };
    },
    openUrl: (url: string) => {
      opened.push(url);
    },
    externalConcurrency: () => options.concurrency ?? 3,
  } as unknown as InstitutionAccess;
  return {
    zotero,
    access,
    prefs: createMemoryPrefAccess(),
    progress: () => captured,
    ensureCalls: () => ensureCalls,
    opened: () => opened,
    addPdf: (itemKey: string) => {
      const set = pdfs.get(itemKey) ?? new Set<number>();
      set.add(nextPdfId++);
      pdfs.set(itemKey, set);
    },
  };
}

function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error('等待超时'));
        return;
      }
      setTimeout(tick, 25);
    };
    tick();
  });
}

const jobContext = (id: string, signal: AbortSignal): JobContext => ({ jobId: id, signal } as unknown as JobContext);

test('勾选「跳过失败项目」时跳过黑名单里的文献，不调用取全文流程', async () => {
  const h = harness('ok');
  writeSkipFailed(h.prefs, true);
  createFulltextBlacklist(h.prefs).add({ libraryId: 1, itemKey: 'AAAA1111' });
  const item = journalItem(1001, 'AAAA1111');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs);

  await attachments.addAvailableFiles([item]);

  assert.equal(h.ensureCalls(), 0, '黑名单条目不应进入取全文流程');
  const progress = h.progress();
  assert.ok(progress);
  assert.equal(progress.state.skipFailed, true);
  assert.equal(progress.state.rows[0]?.status, 'skipped');
  assert.match(progress.state.rows[0]?.text ?? '', /黑名单|跳过/);
  unbind();
});

test('不勾选「跳过失败项目」时照旧完整扫描黑名单条目', async () => {
  const h = harness('ok');
  writeSkipFailed(h.prefs, false);
  createFulltextBlacklist(h.prefs).add({ libraryId: 1, itemKey: 'BBBB2222' });
  const item = journalItem(1002, 'BBBB2222');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs);

  await attachments.addAvailableFiles([item]);

  assert.equal(h.ensureCalls(), 1, '不勾选时黑名单条目仍会被扫描');
  assert.equal(h.progress()?.state.rows[0]?.status, 'ok');
  unbind();
});

test('行内「取消」立即生效：结束该条并写入手动取消黑名单', async () => {
  const h = harness('external');
  const item = journalItem(1003, 'CCCC3333');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs);

  const run = attachments.addAvailableFiles([item]);
  await waitFor(() => (h.progress()?.state.rows[0]?.text ?? '').includes('外部浏览器'));
  const startedAt = Date.now();
  h.progress()?.cancelRow?.(item.id);
  await run;
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 3000, `取消后应立即结束，实际 ${elapsed}ms`);
  assert.equal(h.progress()?.state.rows[0]?.text, '已取消');
  const stored = readJsonPref<Array<{ k: string }>>(h.prefs, BLACKLIST_PREF, []);
  assert.deepEqual(stored.map((entry) => entry.k), ['1/CCCC3333'], '取消的条目进入黑名单');
  unbind();
});

test('整体「取消」立即中止任务，但不把条目写进黑名单', async () => {
  const h = harness('external');
  const item = journalItem(1004, 'DDDD4444');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs);

  const run = attachments.addAvailableFiles([item]);
  await waitFor(() => (h.progress()?.state.rows[0]?.text ?? '').includes('外部浏览器'));
  h.progress()?.cancelAll?.();
  await run;
  assert.equal(h.progress()?.state.cancelled, true);
  const stored = readJsonPref<Array<{ k: string }>>(h.prefs, BLACKLIST_PREF, []);
  assert.deepEqual(stored, [], '整体取消不写黑名单');
  assert.equal(readJsonPref(h.prefs, SKIP_FAILED_PREF, false), false);
  unbind();
});

test('外部浏览器满额后继续分析后续条目，DOI 入队等待，名额空出自动打开下一条', async () => {
  const h = harness('external', { concurrency: 2 });
  const items = ['AAAA0001', 'BBBB0002', 'CCCC0003', 'DDDD0004'].map((key, index) => journalItem(2000 + index, key));
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs);

  const run = attachments.addAvailableFiles(items);
  await waitFor(() => h.opened().length === 2);
  // 关键：闸门去掉后，4 条都在“开门”之前就分析完了（旧的实现会停在 2 条）。
  await waitFor(() => h.ensureCalls() === 4);
  assert.equal(h.opened().length, 2, '只同时打开上限数量的浏览器');
  const rows = h.progress()?.state.rows ?? [];
  assert.ok(rows.some((row) => row.text === '排队等待外部浏览器'), '其余条目标记为排队等待');

  // 取消一个已经打开的条目 → 名额空出 → 队首自动打开。
  const openedKey = h.opened()[0] ?? '';
  const openedItem = items.find((item) => `https://example.test/${item.key}` === openedKey);
  assert.ok(openedItem);
  h.progress()?.cancelRow?.(openedItem.id);
  await waitFor(() => h.opened().length === 3, 8000);
  assert.equal(h.progress()?.state.rows.find((row) => row.id === openedItem.id)?.text, '已取消');

  h.progress()?.cancelAll?.();
  await run;
  unbind();
});

test('条目自己出现 PDF 后立刻标完成，不再依赖基线（下载归位/手动合并都能收尾）', async () => {
  const h = harness('external');
  const item = journalItem(3001, 'EEEE0001');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs);

  const run = attachments.addAvailableFiles([item]);
  await waitFor(() => (h.progress()?.state.rows[0]?.text ?? '').includes('外部浏览器'));
  assert.equal(h.progress()?.state.rows[0]?.status, 'pending');

  // 模拟 PDF 已经挂到条目下（外部浏览器下载完成被归位，或用户手动合并）。
  h.addPdf('EEEE0001');
  await waitFor(() => h.progress()?.state.rows[0]?.text === '已完成', 8000);
  assert.equal(h.progress()?.state.rows[0]?.status, 'ok');

  h.progress()?.cancelAll?.();
  await run;
  unbind();
});
