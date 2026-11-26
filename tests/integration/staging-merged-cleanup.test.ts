import assert from 'node:assert/strict';
import test from 'node:test';
import { clearMergedStagingTags, STAGING_SEARCH_NAME, STAGING_TAG } from '../../src/app/adapters/staging-search.js';

function item(parentItemID: number | undefined, tags: string[], log: string[]) {
  let current = tags.slice();
  return {
    parentItemID,
    getTags: () => current.map((tag) => ({ tag })),
    removeTag: (tag: string) => {
      const before = current.length;
      current = current.filter((entry) => entry !== tag);
      log.push(`remove:${tag}`);
      return current.length !== before;
    },
    saveTx: async () => log.push('save'),
  };
}

test('只清理“已成为子附件（已合并）”的残留标签', async () => {
  const log: string[] = [];
  const items: Record<number, unknown> = {
    1: item(999, [STAGING_TAG], log),      // 已合并 → 清
    2: item(undefined, [STAGING_TAG], log), // 独立未合并 → 保留
    3: item(999, ['other'], log),          // 无标签 → 跳过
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

test('没有检索时安全返回 0', async () => {
  assert.equal(await clearMergedStagingTags({ Searches: { getByLibrary: () => [] } }, 1), 0);
});
