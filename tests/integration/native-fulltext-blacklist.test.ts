import assert from 'node:assert/strict';
import test from 'node:test';
import { bindNativeFulltextMenu, runFulltextMenuFlow } from '../../src/app/adapters/native-fulltext-menu.js';
import { BLACKLIST_PREF, SKIP_FAILED_PREF, createFulltextBlacklist, writeSkipFailed } from '../../src/app/adapters/fulltext-blacklist.js';
import { createMemoryPrefAccess, readJsonPref } from '../../src/app/adapters/prefs.js';
import type { JobContext } from '../../src/contracts/jobs.js';
import type { RuntimeItem, RuntimeZotero } from '../../src/app/runtime.js';
import type { InstitutionAccess } from '../../src/ui/institution-access.js';
import type { ProgressArgs } from '../../src/app/windows/progress.js';
import type { DoiResolution } from '../../src/app/adapters/doi-resolution.js';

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
  checkDoi?: (doi: string, signal?: AbortSignal) => Promise<DoiResolution>;
  progress(): ProgressArgs | null;
  ensureCalls(): number;
  opened(): string[];
  openedUrls(): string[];
  /** 模拟“下载归位/手动合并后条目多出 PDF”。 */
  addPdf(itemKey: string): void;
  /** 模拟 Zotero Notifier 的 item 事件。 */
  notify(event?: string): void;
}

function harness(
  mode: 'ok' | 'external',
  options: {
    concurrency?: number;
    checkDoi?: (doi: string, signal?: AbortSignal) => Promise<DoiResolution>;
  } = {},
): Harness {
  let captured: ProgressArgs | null = null;
  let ensureCalls = 0;
  const opened: string[] = [];
  const openedUrls: string[] = [];
  let observer: { notify(event: string, type: string, ids: number[]): void } | null = null;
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
    Notifier: {
      registerObserver: (value: unknown) => {
        observer = value as { notify(event: string, type: string, ids: number[]): void };
        return 'observer';
      },
      unregisterObserver: () => {
        observer = null;
      },
    },
  } as unknown as RuntimeZotero;
  const access = {
    ensureFulltext: async (ref: { libraryId: number; itemKey: string }) => {
      ensureCalls += 1;
      return mode === 'external'
        ? ({ ok: false, added: false, message: '等待浏览器', pending: true, externalUrl: `https://example.test/${ref.itemKey}` } as unknown as {
            ok: boolean;
            added: boolean;
            message: string;
          })
        : { ok: true, added: false, message: '已有本地 PDF' };
    },
    openUrl: (url: string) => {
      opened.push(url);
      openedUrls.push(url);
    },
    externalConcurrency: () => options.concurrency ?? 3,
  } as unknown as InstitutionAccess;
  return {
    zotero,
    access,
    prefs: createMemoryPrefAccess(),
    checkDoi: options.checkDoi,
    progress: () => captured,
    ensureCalls: () => ensureCalls,
    opened: () => opened,
    openedUrls: () => openedUrls,
    addPdf: (itemKey: string) => {
      const set = pdfs.get(itemKey) ?? new Set<number>();
      set.add(nextPdfId++);
      pdfs.set(itemKey, set);
    },
    notify: (event = 'modify') => {
      observer?.notify(event, 'item', []);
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
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);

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
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);

  await attachments.addAvailableFiles([item]);

  assert.equal(h.ensureCalls(), 1, '不勾选时黑名单条目仍会被扫描');
  assert.equal(h.progress()?.state.rows[0]?.status, 'ok');
  unbind();
});

test('行内「取消」立即生效：结束该条并写入手动取消黑名单', async () => {
  const h = harness('external');
  const item = journalItem(1003, 'CCCC3333');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);

  const run = attachments.addAvailableFiles([item]);
  await waitFor(() => (h.progress()?.state.rows[0]?.text ?? '').includes('浏览器'));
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
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);

  const run = attachments.addAvailableFiles([item]);
  await waitFor(() => (h.progress()?.state.rows[0]?.text ?? '').includes('浏览器'));
  h.progress()?.cancelAll?.();
  await run;
  assert.equal(h.progress()?.state.cancelled, true);
  const stored = readJsonPref<Array<{ k: string }>>(h.prefs, BLACKLIST_PREF, []);
  assert.deepEqual(stored, [], '整体取消不写黑名单');
  assert.equal(readJsonPref(h.prefs, SKIP_FAILED_PREF, false), false);
  unbind();
});

test('网页门禁：打开数到上限就暂停分析，名额释放（PDF 完成/取消）后继续下一条', async () => {
  const h = harness('external', { concurrency: 2 });
  const items = ['AAAA0001', 'BBBB0002', 'CCCC0003', 'DDDD0004'].map((key, index) => journalItem(2000 + index, key));
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);

  const run = attachments.addAvailableFiles(items);
  try {
    await waitFor(() => h.opened().length === 2);
    // 已打开 2 个页面（=上限），后面的条目应停在门禁上，不会继续打开。
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(h.opened().length, 2, '只同时打开上限数量的浏览器');
    assert.equal(h.ensureCalls(), 2, '满额时不再分析后续条目');

    // 取消一个已经打开的条目 → 名额空出 → 下一条才会被分析并打开。
    const openedKey = h.opened()[0] ?? '';
    const openedItem = items.find((item) => `https://example.test/${item.key}` === openedKey);
    assert.ok(openedItem);
    h.progress()?.cancelRow?.(openedItem.id);
    await waitFor(() => h.ensureCalls() === 3, 8000);
    await waitFor(() => h.opened().length === 3, 8000);
    assert.equal(h.progress()?.state.rows.find((row) => row.id === openedItem.id)?.text, '已取消');
  } finally {
    h.progress()?.cancelAll?.();
    await run;
    unbind();
  }
});

test('条目自己出现 PDF 后立刻标完成，不再依赖基线（下载归位/手动合并都能收尾）', async () => {
  const h = harness('external');
  const item = journalItem(3001, 'EEEE0001');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);

  const run = attachments.addAvailableFiles([item]);
  await waitFor(() => (h.progress()?.state.rows[0]?.text ?? '').includes('浏览器'));
  assert.equal(h.progress()?.state.rows[0]?.status, 'pending');

  // 模拟 PDF 已经挂到条目下（外部浏览器下载完成被归位，或用户手动合并）。
  h.addPdf('EEEE0001');
  await waitFor(() => h.progress()?.state.rows[0]?.text === '已完成', 8000);
  assert.equal(h.progress()?.state.rows[0]?.status, 'ok');

  h.progress()?.cancelAll?.();
  await run;
  unbind();
});

test('DOI 解析失败：不开浏览器、记入失败黑名单；下次勾选后直接跳过', async () => {
  const checkDoi = async (doi: string): Promise<{ status: 'not_found'; doi: string; reason: string; checkedAt: string }> => ({
    status: 'not_found',
    doi,
    reason: 'doi.org 未找到该 DOI（可能写错或未注册）',
    checkedAt: '2026-12-04T00:00:00.000Z',
  });
  const h = harness('external', { checkDoi: checkDoi as never });
  const item = journalItem(4001, 'FFFF0001');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  let unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);
  await attachments.addAvailableFiles([item]);
  assert.equal(h.ensureCalls(), 0, 'DOI 解析失败不应进入取全文流程');
  assert.equal(h.progress()?.state.rows[0]?.text, '无DOI');
  const stored = readJsonPref<Array<{ k: string; r: string }>>(h.prefs, BLACKLIST_PREF, []);
  assert.deepEqual(stored.map((entry) => entry.k), ['1/FFFF0001']);
  assert.equal(stored[0]?.r, 'doi_not_found', '失败原因写进黑名单');
  unbind();

  // 下次勾选「跳过此前失败项目」：直接跳过，不再走到 ensure。
  writeSkipFailed(h.prefs, true);
  const again = harness('external', { checkDoi: checkDoi as never });
  again.prefs.values.set(BLACKLIST_PREF, h.prefs.values.get(BLACKLIST_PREF));
  again.prefs.values.set(SKIP_FAILED_PREF, h.prefs.values.get(SKIP_FAILED_PREF));
  unbind = bindNativeFulltextMenu(again.zotero, again.access, jobContext, again.prefs, again.checkDoi);
  const againAttachments = again.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  await againAttachments.addAvailableFiles([item]);
  assert.equal(again.ensureCalls(), 0);
  assert.equal(again.progress()?.state.rows[0]?.status, 'skipped');
  assert.equal(again.progress()?.state.rows[0]?.text, '已跳过');
  unbind();
});

test('网页门禁：打开数达到上限就暂停分析，PDF 完成（或取消）后才继续下一条', async () => {
  const h = harness('external', { concurrency: 1 });
  const items = [journalItem(5001, 'GGGG0001'), journalItem(5002, 'HHHH0002')];
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);

  const run = attachments.addAvailableFiles(items);
  await waitFor(() => h.opened().length === 1);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(h.ensureCalls(), 1, '已打开 1 个页面时，下一条要等门禁');
  assert.equal(h.progress()?.state.rows[1]?.status, 'pending');

  // 取消这一条 → 名额释放 → 下一条才会被分析并打开。
  const openedItem = items[0]!;
  h.progress()?.cancelRow?.(openedItem.id);
  await waitFor(() => h.ensureCalls() === 2, 8000);
  await waitFor(() => h.opened().length === 2, 8000);

  h.progress()?.cancelAll?.();
  await run;
  unbind();
});

test('Notifier 事件触发：条目出现 PDF 后立即完成，不等 5 秒兜底轮询', async () => {
  const h = harness('external');
  const item = journalItem(6001, 'IIII0001');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);
  const run = attachments.addAvailableFiles([item]);
  try {
    await waitFor(() => (h.progress()?.state.rows[0]?.text ?? '').includes('浏览器'));
    assert.equal(h.progress()?.state.rows[0]?.status, 'pending');
    // 模拟 PDF 挂到条目后 Zotero 发出 item modify 事件（兜底轮询是 5 秒一次）。
    h.addPdf('IIII0001');
    const started = Date.now();
    h.notify('modify');
    await waitFor(() => h.progress()?.state.rows[0]?.text === '已完成', 3000);
    assert.ok(Date.now() - started < 3000, '应由事件立即触发完成');
    assert.equal(h.progress()?.state.rows[0]?.status, 'ok');
  } finally {
    h.progress()?.cancelAll?.();
    await run;
    unbind();
  }
});

test('打开浏览器前已检测到 PDF：不再打开页面，直接标已完成', async () => {
  const h = harness('external');
  const item = journalItem(7001, 'JJJJ0001');
  // 模拟“ensure 已返回外部 URL，但真正打开前 PDF 已经归位”的竞态。
  h.addPdf('JJJJ0001');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);
  try {
    await attachments.addAvailableFiles([item]);
    assert.equal(h.opened().length, 0, '已经检测到 PDF 就不该再打开浏览器');
    assert.equal(h.progress()?.state.rows[0]?.text, '已完成');
    assert.equal(h.progress()?.state.rows[0]?.status, 'ok');
  } finally {
    unbind();
  }
});

test('进度窗口行标题带 DOI，点击标题走外部浏览器打开', async () => {
  const h = harness('ok');
  const item = journalItem(8001, 'DOITEST1');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);
  try {
    await attachments.addAvailableFiles([item]);
    const row = h.progress()?.state.rows[0];
    assert.equal(row?.url, 'https://doi.org/10.1000/doitest1', '行标题带 doi.org 链接');
    h.progress()?.openUrl?.('https://doi.org/10.1000/doitest1');
    assert.deepEqual(h.openedUrls(), ['https://doi.org/10.1000/doitest1'], '点击标题调用外部浏览器打开渠道');
  } finally {
    unbind();
  }
});

test('条目本来就有 PDF：运行一开始就直接完成，不排队、不占浏览器名额', async () => {
  const h = harness('external', { concurrency: 1 });
  const withPdf = journalItem(9101, 'HAVEPDF1');
  const needsBrowser = journalItem(9102, 'NEEDBRW1');
  h.addPdf('HAVEPDF1');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);
  const run = attachments.addAvailableFiles([withPdf, needsBrowser]);
  try {
    await waitFor(() => h.opened().length === 1, 8000);
    const rows = h.progress()?.state.rows ?? [];
    assert.equal(rows.find((row) => row.id === withPdf.id)?.status, 'ok', '有 PDF 的条目直接完成');
    assert.equal(rows.find((row) => row.id === withPdf.id)?.text, '已完成');
    assert.deepEqual(h.opened(), [`https://example.test/NEEDBRW1`], '只应为没有 PDF 的条目打开浏览器');
    assert.equal(h.ensureCalls(), 1, '有 PDF 的条目不进入取全文流程');
  } finally {
    h.progress()?.cancelAll?.();
    await run;
    unbind();
  }
});

test('打开浏览器后超时没检测到 PDF：判失败、记黑名单，不再让整轮卡住', async () => {
  const h = harness('external');
  h.prefs.set('fulltext.externalTimeoutMs', '1000');
  const item = journalItem(9201, 'TIMEOUT1');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const unbind = bindNativeFulltextMenu(h.zotero, h.access, jobContext, h.prefs, h.checkDoi);
  const run = attachments.addAvailableFiles([item]);
  try {
    await waitFor(() => h.opened().length === 1, 8000);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    h.notify('modify');
    await waitFor(() => h.progress()?.state.rows[0]?.status === 'failed', 8000);
    await run;
    assert.equal(h.progress()?.state.rows[0]?.status, 'failed');
    assert.equal(h.progress()?.state.rows[0]?.text, '超时未检测到 PDF');
    const stored = readJsonPref<Array<{ k: string; r: string }>>(h.prefs, BLACKLIST_PREF, []);
    assert.deepEqual(stored.map((entry) => [entry.k, entry.r]), [['1/TIMEOUT1', 'timeout']], '超时条目进入失败黑名单');
  } finally {
    unbind();
  }
});

test('独立菜单入口：运行结束后恢复原生 addAvailableFiles，原生查找全文不受影响', async () => {
  const h = harness('ok');
  const item = journalItem(9301, 'STANDAL1');
  const attachments = h.zotero.Attachments as unknown as { addAvailableFiles: (items: RuntimeItem[]) => Promise<unknown> };
  const nativeBefore = attachments.addAvailableFiles;
  await runFulltextMenuFlow(h.zotero, h.access, jobContext, h.prefs, [item], h.checkDoi);
  assert.equal(attachments.addAvailableFiles, nativeBefore, '结束后恢复原生实现');
  assert.equal(h.progress()?.state.rows[0]?.status, 'ok');
  assert.equal(h.progress()?.state.rows[0]?.text, '已完成');
});
