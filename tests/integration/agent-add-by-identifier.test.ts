// 测试：有 DOI 时优先走 Zotero 原生标识符管线；不可用时回退。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentCollectionWritePort } from '../../src/app/agent/catalog.js';
import type { JobContext } from '../../src/contracts/jobs.js';

const ctx = {
  jobId: 'j',
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  reportProgress() {},
  now: () => '2026-01-01T00:00:00.000Z',
} as unknown as JobContext;

function makeZotero(translateItems: Array<{ libraryID?: number; key?: string }> | null) {
  return {
    Items: { getByLibraryAndKeyAsync: async () => null },
    Collections: { getByLibraryAndKeyAsync: async () => ({ id: 42 }) },
    Translate: translateItems === null
      ? undefined
      : {
          Search: class {
            setIdentifier() {}
            setLibraryID() {}
            async getTranslators() { return [{ translatorID: 'x' }]; }
            setTranslator() {}
            async translate() { return translateItems; }
          },
        },
  };
}

const services = {
  storage: {
    addItemFromIdentity: async () => {
      throw new Error('不应回退到手工建条目');
    },
    addExistingItemToCollection: async () => {
      throw new Error('unused');
    },
  },
} as never;

test('有 DOI 时由 Zotero 原生管线建条目', async () => {
  const port = createAgentCollectionWritePort({
    zotero: makeZotero([{ libraryID: 1, key: 'NEWKEY' }]) as never,
    services,
  });
  const result = await port.add({ item: null, title: null, doi: '10.1000/x', target: { libraryId: 1, collectionKey: 'JZ4T7L7K' } }, ctx);
  assert.equal(result.value?.status, 'created');
  assert.deepEqual(result.value?.item, { libraryId: 1, itemKey: 'NEWKEY' });
});

test('Zotero 不支持标识符管线时回退到插件路径', async () => {
  let fallbackCalled = false;
  const port = createAgentCollectionWritePort({
    zotero: makeZotero(null) as never,
    services: {
      storage: {
        addItemFromIdentity: async () => {
          fallbackCalled = true;
          return { value: { status: 'created', item: { libraryId: 1, itemKey: 'FB' }, reason: null, undoToken: null }, error: null };
        },
        addExistingItemToCollection: async () => ({ value: null, error: null }),
      },
    } as never,
  });
  await port.add({ item: null, title: null, doi: '10.1000/x', target: { libraryId: 1, collectionKey: 'JZ4T7L7K' } }, ctx);
  assert.equal(fallbackCalled, true, '不可用时应回退');
});
