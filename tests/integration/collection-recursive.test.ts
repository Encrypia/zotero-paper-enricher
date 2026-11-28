import assert from 'node:assert/strict';
import test from 'node:test';
import { createCollectionQuery } from '../../src/app/adapters/zotero-library.js';
import type { RuntimeCollection, RuntimeZotero } from '../../src/app/runtime.js';
import type { JobContext } from '../../src/contracts/jobs.js';

/**
 * 模拟真实 Zotero：集合数据未 loadDataType 前，getChildItems / getDescendents 会抛错。
 * 用来钉住“枚举跟随 Zotero 显示子收藏夹开关”这一行为。
 */
function fakeZotero() {
  const loaded = new Set<string>();
  const items = new Map<number, { id: number; key: string; libraryID: number; deleted: boolean; isRegularItem(): boolean }>();
  const makeItem = (id: number, key: string) => {
    items.set(id, { id, key, libraryID: 1, deleted: false, isRegularItem: () => true });
  };
  for (const [id, key] of [[1, 'ITEM0001'], [2, 'ITEM0002'], [3, 'ITEM0003'], [4, 'ITEM0004']] as const) makeItem(id, key);

  const childrenOf: Record<number, number[]> = { 10: [11, 12], 11: [13], 12: [], 13: [] };
  const itemsOf: Record<number, number[]> = { 10: [1], 11: [2], 12: [3], 13: [4] };
  const meta: Record<number, { key: string; name: string; parentID: number | false }> = {
    10: { key: 'ROOTKEY0', name: '毕业论文', parentID: false },
    11: { key: 'CHILDKEY1', name: '第1章', parentID: 10 },
    12: { key: 'CHILDKEY2', name: '第2章', parentID: 10 },
    13: { key: 'CHILDKEY3', name: '1.3 小节', parentID: 11 },
  };
  const collections = new Map<number, RuntimeCollection>();
  for (const id of Object.keys(meta).map(Number)) {
    const entry = meta[id]!;
    const collection = {
      id,
      key: entry.key,
      libraryID: 1,
      name: entry.name,
      parentID: entry.parentID,
      async loadDataType(type: string) {
        loaded.add(`${id}:${type}`);
      },
      async getChildItems() {
        if (!loaded.has(`${id}:childItems`)) throw new Error('childItems not loaded');
        return itemsOf[id] ?? [];
      },
      getChildCollections() {
        if (!loaded.has(`${id}:childCollections`)) throw new Error('childCollections not loaded');
        return childrenOf[id] ?? [];
      },
      getDescendents() {
        if (!loaded.has(`${id}:childCollections`)) throw new Error('childCollections not loaded');
        // 与 Zotero 10 一致：返回 {id,key,name,type} 描述对象，而不是 Collection 实例。
        return id === 10
          ? [11, 12, 13].map((childID) => ({
              id: childID,
              key: meta[childID]!.key,
              name: meta[childID]!.name,
              type: 'collection',
            }))
          : [];
      },
    } as unknown as RuntimeCollection;
    collections.set(id, collection);
  }

  const zotero = {
    Items: {
      async getAsync(id: number | number[]) {
        if (Array.isArray(id)) return id.map((value) => items.get(value) ?? false);
        return items.get(id) ?? false;
      },
      get: (id: number) => items.get(id) ?? false,
      async getByLibraryAndKeyAsync(_libraryId: number, key: string) {
        for (const [id, entry] of Object.entries(meta)) {
          if (entry.key === key) return collections.get(Number(id)) ?? false;
        }
        return false;
      },
    },
    Collections: {
      async getByLibraryAndKeyAsync(_libraryId: number, key: string) {
        for (const [id, entry] of Object.entries(meta)) {
          if (entry.key === key) return collections.get(Number(id)) ?? false;
        }
        return false;
      },
      get: (id: number) => collections.get(id) ?? false,
      getByLibrary: () => [...collections.values()],
    },
  } as unknown as RuntimeZotero;
  return { zotero, loaded };
}

const ctx = {
  jobId: 'collection-test',
  signal: new AbortController().signal,
  logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  now: () => new Date().toISOString(),
  reportProgress: () => {},
} as unknown as JobContext;
const root = { libraryId: 1, collectionKey: 'ROOTKEY0' };

test('勾选“显示子收藏夹条目”时，枚举该收藏夹的全部后代条目', async () => {
  const { zotero, loaded } = fakeZotero();
  const result = await createCollectionQuery(zotero).listCollectionItems(root, { includeSubcollections: true }, ctx);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.value?.map((item) => item.itemKey).sort(), ['ITEM0001', 'ITEM0002', 'ITEM0003', 'ITEM0004']);
  assert.ok(loaded.has('10:childItems'), '应先按需加载集合数据再枚举');
});

test('未勾选时只枚举当前收藏夹的直接条目', async () => {
  const { zotero } = fakeZotero();
  const result = await createCollectionQuery(zotero).listCollectionItems(root, { includeSubcollections: false }, ctx);
  assert.deepEqual(result.value?.map((item) => item.itemKey), ['ITEM0001']);
});

test('getDescendents 不可用时，退回 parentID 树递归，结果一致', async () => {
  const { zotero } = fakeZotero();
  for (const collection of (zotero.Collections as unknown as { getByLibrary(): RuntimeCollection[] }).getByLibrary()) {
    (collection as unknown as { getDescendents?: unknown }).getDescendents = undefined;
  }
  const result = await createCollectionQuery(zotero).listCollectionItems(root, { includeSubcollections: true }, ctx);
  assert.deepEqual(result.value?.map((item) => item.itemKey).sort(), ['ITEM0001', 'ITEM0002', 'ITEM0003', 'ITEM0004']);
});
