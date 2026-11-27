import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearMergedStagingTags,
  createStagingMergeWatcher,
  STAGING_SEARCH_NAME,
  STAGING_TAG,
} from '../../src/app/adapters/staging-search.js';

function item(options: { parent?: number; tags?: string[]; file?: boolean | null }, log: string[] = []) {
  let current = (options.tags ?? []).slice();
  const value = {
    parentItemID: options.parent,
    getTags: () => current.map((tag) => ({ tag })),
    removeTag: (tag: string) => {
      const before = current.length;
      current = current.filter((entry) => entry !== tag);
      log.push(`remove:${tag}`);
      return current.length !== before;
    },
    saveTx: async () => log.push('save'),
  };
  if (options.file === null) return value;
  return { ...value, fileExists: async () => options.file !== false };
}

test('只清理“已成为子附件（已合并）”的残留标签', async () => {
  const log: string[] = [];
  const items: Record<number, unknown> = {
    1: item({ parent: 999, tags: [STAGING_TAG] }, log), // 已合并 → 清
    2: item({ tags: [STAGING_TAG], file: true }), // 独立未合并 → 保留
    3: item({ parent: 999, tags: ['other'] }, log), // 无标签 → 跳过
  };
  const cleared = await clearMergedStagingTags(
    {
      Searches: {
        getByLibrary: () => [{ name: STAGING_SEARCH_NAME, search: async () => [1, 2, 3] }],
      },
      Items: { getAsync: async (id: number) => items[id] ?? null },
    },
    1,
  );
  assert.equal(cleared, 1);
  assert.deepEqual(log, ['remove:' + STAGING_TAG, 'save']);
});

test('文件已丢失的独立 PDF 也移出「全文待合并」，还能打开的不动', async () => {
  const log: string[] = [];
  const items: Record<number, unknown> = {
    1: item({ tags: [STAGING_TAG], file: false }, log), // 文件丢失 → 清
    2: item({ tags: [STAGING_TAG], file: true }), // 正常 → 保留
    3: item({ tags: [STAGING_TAG], file: null }), // 无法判断 → 保留
  };
  const cleared = await clearMergedStagingTags(
    { Searches: { getByLibrary: () => [{ name: STAGING_SEARCH_NAME, search: async () => [1, 2, 3] }] }, Items: { getAsync: async (id: number) => items[id] ?? null } },
    1,
  );
  assert.equal(cleared, 1);
  assert.deepEqual(log, ['remove:' + STAGING_TAG, 'save']);
});

test('没有检索时安全返回 0', async () => {
  assert.equal(await clearMergedStagingTags({ Searches: { getByLibrary: () => [] } }, 1), 0);
});

test('合并即刻生效：条目修改通知里，附件一有父条目就摘掉标签', async () => {
  const log: string[] = [];
  let observer: { notify(event: string, type: string, ids: number[]): Promise<void> } | null = null;
  let unregistered = false;
  const target = item({ parent: 555, tags: [STAGING_TAG] }, log);
  const dispose = createStagingMergeWatcher({
    Notifier: {
      registerObserver: (value: unknown) => {
        observer = value as { notify(event: string, type: string, ids: number[]): Promise<void> };
        return 1;
      },
      unregisterObserver: () => {
        unregistered = true;
      },
    },
    Items: { getAsync: async () => target },
  });
  assert.ok(observer, '应注册条目监听');
  await (observer as unknown as { notify(event: string, type: string, ids: number[]): Promise<void> }).notify('modify', 'item', [7]);
  assert.deepEqual(log, ['remove:' + STAGING_TAG, 'save']);
  dispose();
  assert.equal(unregistered, true);
});

test('监听器只处理附件，不误伤普通文献', async () => {
  let observer: { notify(event: string, type: string, ids: number[]): Promise<void> } | null = null;
  const dispose = createStagingMergeWatcher({
    Notifier: { registerObserver: (value: unknown) => { observer = value as { notify(event: string, type: string, ids: number[]): Promise<void> }; return 1; }, unregisterObserver: () => {} },
    Items: { getAsync: async () => item({ tags: ['other'] }) },
  });
  await (observer as unknown as { notify(event: string, type: string, ids: number[]): Promise<void> }).notify('modify', 'item', [1]);
  await (observer as unknown as { notify(event: string, type: string, ids: number[]): Promise<void> }).notify('modify', 'collection', [1]);
  dispose();
});
