import assert from 'node:assert/strict';
import test from 'node:test';
import { restoreStoredFile, resetCloudRestoreBackoff } from '../../src/app/adapters/cloud-file-restore.js';
import { cloudOnlyPdf, primaryLocalPdf } from '../../src/app/adapters/primary-pdf.js';
import { createInstitutionAccess } from '../../src/app/adapters/institution-access.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import type { RuntimeItem, RuntimeZotero } from '../../src/app/runtime.js';
import type { JobContext } from '../../src/contracts/jobs.js';

function attachment(options: { exists: boolean; id?: number; key?: string }): RuntimeItem & { setExists(value: boolean): void } {
  let exists = options.exists;
  const item = {
    id: options.id ?? 2,
    key: options.key ?? 'PDFKEY',
    libraryID: 1,
    itemType: 'attachment',
    deleted: false,
    attachmentContentType: 'application/pdf',
    isAttachment: () => true,
    isRegularItem: () => false,
    isStoredFileAttachment: () => true,
    fileExists: async () => exists,
    getField: () => '',
    setField: () => undefined,
    saveTx: async () => 1,
    getAttachments: () => [],
    getTags: () => [],
    addTag: () => true,
    removeTag: () => true,
    setExists(value: boolean) {
      exists = value;
    },
  };
  return item as unknown as RuntimeItem & { setExists(value: boolean): void };
}

function parent(attachmentId: number): RuntimeItem {
  return {
    id: 1,
    key: 'PARENT',
    libraryID: 1,
    itemType: 'journalArticle',
    deleted: false,
    isAttachment: () => false,
    isRegularItem: () => true,
    getAttachments: () => [attachmentId],
    getField: (field: string) => (field === 'DOI' ? '10.1000/example' : ''),
    setField: () => undefined,
    saveTx: async () => 1,
    getTags: () => [],
    addTag: () => true,
    removeTag: () => true,
    loadDataType: async () => undefined,
  } as unknown as RuntimeItem;
}

function zoteroWith(items: Record<number, unknown>, runner?: { downloadFile(target: RuntimeItem): Promise<unknown> }): RuntimeZotero {
  return {
    Items: {
      getAsync: async (id: number) => items[id] ?? false,
      get: (id: number) => items[id] ?? false,
      getByLibraryAndKeyAsync: async (_libraryId: number, key: string) =>
        Object.values(items).find((value) => (value as { key?: string }).key === key) ?? false,
    },
    Sync: runner ? { Runner: runner } : undefined,
  } as unknown as RuntimeZotero;
}

test('云端有文件时自动取回，第二次直接判定本地已有', async () => {
  resetCloudRestoreBackoff();
  const pdf = attachment({ exists: false });
  let downloads = 0;
  const zotero = zoteroWith({ 2: pdf }, {
    async downloadFile() {
      downloads += 1;
      (pdf as unknown as { setExists(v: boolean): void }).setExists(true);
      return true;
    },
  });
  const first = await restoreStoredFile(zotero, pdf);
  assert.equal(first.restored, true);
  assert.equal(first.reason, 'downloaded');
  assert.equal(downloads, 1);
  const second = await restoreStoredFile(zotero, pdf);
  assert.equal(second.reason, 'local');
  assert.equal(downloads, 1, '已有文件不再请求云端');
});

test('未接入同步时明确返回 sync-unavailable，不抛错', async () => {
  resetCloudRestoreBackoff();
  const pdf = attachment({ exists: false, key: 'NOSYNC' });
  const result = await restoreStoredFile(zoteroWith({ 2: pdf }), pdf);
  assert.deepEqual(result, { restored: false, reason: 'sync-unavailable' });
});

test('同步拒绝后进入退避，短时间内不重复请求', async () => {
  resetCloudRestoreBackoff();
  const pdf = attachment({ exists: false, key: 'DECLINED' });
  let downloads = 0;
  const zotero = zoteroWith({ 2: pdf }, { async downloadFile() {
    downloads += 1;
    return false;
  } });
  assert.equal((await restoreStoredFile(zotero, pdf)).reason, 'sync-declined');
  assert.equal((await restoreStoredFile(zotero, pdf)).reason, 'backoff');
  assert.equal(downloads, 1);
});

test('云端下载超时按失败处理，不无限等待', async () => {
  resetCloudRestoreBackoff();
  const pdf = attachment({ exists: false, key: 'SLOW' });
  const zotero = zoteroWith({ 2: pdf }, { downloadFile: () => new Promise(() => undefined) });
  const result = await restoreStoredFile(zotero, pdf, 50);
  assert.equal(result.restored, false);
  assert.equal(result.reason, 'timeout');
});

test('只在附件记录、文件在云端时：先取回再当作已有 PDF', async () => {
  resetCloudRestoreBackoff();
  const pdf = attachment({ exists: false, key: 'CLOUDONLY' });
  const item = parent(2);
  const zotero = zoteroWith({ 1: item, 2: pdf }, { async downloadFile() {
    (pdf as unknown as { setExists(v: boolean): void }).setExists(true);
    return true;
  } });
  assert.equal(await cloudOnlyPdf(zotero, item), true);
  const found = await primaryLocalPdf(zotero, item);
  assert.equal(found, pdf, '取回后应返回该附件，而不是判定“没有全文”');
  assert.equal(await cloudOnlyPdf(zotero, item), false);
});

test('补全入口遇到云端已有 PDF 时提示先同步，不再去出版社下载', async () => {
  resetCloudRestoreBackoff();
  const pdf = attachment({ exists: false, key: 'CLOUDONLY2' });
  const item = parent(2);
  let resolverCalls = 0;
  type Attachments = NonNullable<RuntimeZotero['Attachments']>;
  const zotero = zoteroWith({ 1: item, 2: pdf }) as RuntimeZotero & { Attachments: Attachments };
  zotero.Attachments = {
    getFileResolvers: async () => {
      resolverCalls += 1;
      return [];
    },
    addFileFromURLs: async () => null,
    downloadFirstAvailableFile: async () => false,
  } as unknown as Attachments;
  const access = createInstitutionAccess(createMemoryPrefAccess(), zotero);
  const ctx = { jobId: 'cloud-only', signal: new AbortController().signal } as JobContext;
  const result = await access.ensureFulltext!({ libraryId: 1, itemKey: 'PARENT' }, ctx, { number: 1, total: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.added, false);
  assert.match(result.message, /云端已有 PDF/);
  assert.equal(resolverCalls, 0, '云端已有就不应再找出版社下载');
});
