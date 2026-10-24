import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAgentLibraryPort } from '../../src/app/adapters/agent-library.js';
import type { JobContext } from '../../src/contracts/jobs.js';
import type { JobLogger } from '../../src/contracts/logging.js';
import type { RuntimeItem, RuntimeZotero } from '../../src/app/runtime.js';

const logger: JobLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return logger;
  },
};

function createCtx(): JobContext {
  return {
    jobId: 'job-library-adapter',
    signal: new AbortController().signal,
    logger,
    reportProgress() {},
    now: () => '2026-01-01T00:00:00.000Z',
  };
}

interface FakeItemOptions {
  id: number;
  key: string;
  itemType?: string;
  title?: string;
  doi?: string;
  abstract?: string;
  parentItemID?: number | null;
  attachmentIds?: number[];
  contentType?: string | null;
  fileExists?: boolean;
}

function createFakeItem(options: FakeItemOptions): RuntimeItem {
  const itemType = options.itemType ?? 'journalArticle';
  const regular = itemType !== 'attachment' && itemType !== 'note' && itemType !== 'annotation';
  const item: RuntimeItem = {
    id: options.id,
    key: options.key,
    libraryID: 1,
    itemType,
    deleted: false,
    parentItemID: options.parentItemID ?? null,
    attachmentContentType: options.contentType ?? null,
    isRegularItem: () => regular,
    isAttachment: () => itemType === 'attachment',
    saveTx: async () => options.id,
    getAttachments: () => {
      // 与 Zotero 一致：附件条目调用会抛错
      if (itemType === 'attachment') {
        throw new Error('getAttachments() cannot be called on attachment items');
      }
      return options.attachmentIds ?? [];
    },
    fileExists: async () => options.fileExists === true,
    getTags: () => [],
    getCollections: () => [],
    getField: (field: string) => {
      if (field === 'title') return options.title ?? '';
      if (field === 'DOI') return options.doi ?? '';
      if (field === 'abstractNote') return options.abstract ?? '';
      return '';
    },
  } as unknown as RuntimeItem;
  return item;
}

function createRuntime(
  items: RuntimeItem[],
  scanIds: number[],
): { zotero: RuntimeZotero; getAllArgs: Array<unknown[]> } {
  const byId = new Map(items.map((item) => [item.id, item]));
  const getAllArgs: Array<unknown[]> = [];
  const zotero = {
    Items: {
      getAsync: async (id: number) => byId.get(id) ?? false,
      getAll: async (...args: unknown[]) => {
        getAllArgs.push(args);
        return scanIds;
      },
      getByLibraryAndKeyAsync: async (_libraryId: number, key: string) =>
        items.find((item) => item.key === key) ?? false,
    },
    Libraries: { userLibraryID: 1, get: () => false, getAll: () => [] },
    Collections: { get: () => false },
    getMainWindow: () => null,
  } as unknown as RuntimeZotero;
  return { zotero, getAllArgs };
}

describe('文库适配器全库扫描', () => {
  it('只扫描顶层条目，避免对附件条目调用 getAttachments', async () => {
    const pdf = createFakeItem({
      id: 10,
      key: 'ATT00001',
      itemType: 'attachment',
      parentItemID: 1,
      contentType: 'application/pdf',
      fileExists: true,
    });
    const paper = createFakeItem({
      id: 1,
      key: 'BIB00001',
      title: '论文一',
      doi: '10.1000/a',
      abstract: '摘要',
      attachmentIds: [10],
    });
    const { zotero, getAllArgs } = createRuntime([paper, pdf], [1]);
    const port = createAgentLibraryPort({ zotero, defaultLibraryId: 1 });

    const result = await port.search({ text: '', collection: null, missingField: null, offset: 0, limit: 10 }, createCtx());

    assert.equal(result.status, 'success');
    assert.deepEqual(getAllArgs, [[1, true, false, true]]);
    assert.deepEqual(
      result.value?.map((entry) => entry.item.itemKey),
      ['BIB00001'],
    );
    assert.equal(result.value?.[0]?.missing.fulltext, false);
  });

  it('附件条目自身作为条目传入时不抛错（选择含非文献）', async () => {
    const pdf = createFakeItem({
      id: 10,
      key: 'ATT00001',
      itemType: 'attachment',
      parentItemID: 1,
      contentType: 'application/pdf',
    });
    const { zotero } = createRuntime([pdf], []);
    const port = createAgentLibraryPort({ zotero, defaultLibraryId: 1 });

    const result = await port.get([{ libraryId: 1, itemKey: 'ATT00001' }], createCtx());

    assert.equal(result.status, 'success');
    assert.equal(result.value?.[0]?.item.itemKey, 'ATT00001');
    // 非文献条目不做 PDF 扫描（附件条目调用 getAttachments 会抛错），按"无本地 PDF"回报
    assert.equal(result.value?.[0]?.missing.fulltext, true);
  });

  it('检索页不含笔记/网页，避免整页被 13 过滤成空', async () => {
    const note = createFakeItem({ id: 30, key: 'NOTE0001', itemType: 'note', title: '' });
    const webpage = createFakeItem({ id: 31, key: 'WEB00001', itemType: 'webpage', title: 'A page' });
    const paper = createFakeItem({ id: 32, key: 'BIB00003', title: 'Zeta paper' });
    const { zotero } = createRuntime([note, webpage, paper], [30, 31, 32]);
    const port = createAgentLibraryPort({ zotero, defaultLibraryId: 1 });

    const result = await port.search(
      { text: null, collection: null, missingField: null, offset: 0, limit: 2 },
      createCtx(),
    );

    assert.deepEqual(
      result.value?.map((entry) => entry.item.itemKey),
      ['BIB00003'],
    );
  });

  it('文献缺少本地 PDF 时标记 fulltext 缺失', async () => {
    const paper = createFakeItem({ id: 2, key: 'BIB00002', title: '论文二' });
    const { zotero } = createRuntime([paper], [2]);
    const port = createAgentLibraryPort({ zotero, defaultLibraryId: 1 });

    const result = await port.search({ text: '', collection: null, missingField: null, offset: 0, limit: 10 }, createCtx());

    assert.equal(result.value?.[0]?.missing.fulltext, true);
    assert.equal(result.value?.[0]?.missing.abstract, true);
  });
});
