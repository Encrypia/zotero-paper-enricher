import assert from 'node:assert/strict';
import test from 'node:test';
import { clearAllStagingTags } from '../../src/app/adapters/staging-cleanup.js';
import { STAGING_SEARCH_NAME, STAGING_TAG } from '../../src/app/adapters/staging-search.js';

function makeItem(tags: string[], log: string[]) {
  let current = tags.slice();
  return {
    getTags: () => current.map((tag) => ({ tag })),
    removeTag: (tag: string) => {
      const before = current.length;
      current = current.filter((entry) => entry !== tag);
      log.push(`remove:${tag}`);
      return current.length !== before;
    },
    saveTx: async () => {
      log.push('save');
    },
  };
}

test('把「全文待合并」里的条目全部清掉标签', async () => {
  const log: string[] = [];
  const items: Record<number, unknown> = {
    11: makeItem([STAGING_TAG, 'x'], log),
    12: makeItem([STAGING_TAG], log),
    13: makeItem(['other'], log),
  };
  const result = await clearAllStagingTags(
    {
      Searches: {
        getByLibrary: () => [
          {
            name: STAGING_SEARCH_NAME,
            search: async () => [11, 12, 13],
          },
        ],
      },
      Items: { getAsync: async (id: number) => items[id] ?? null },
    },
    1,
  );
  assert.equal(result.cleared, 2, '只有带标签的两条被清');
  assert.equal(result.error, '');
  assert.equal(log.filter((entry) => entry === 'save').length, 2);
});

test('没有该虚拟收藏夹时不做事', async () => {
  const result = await clearAllStagingTags({ Searches: { getByLibrary: () => [] } }, 1);
  assert.equal(result.cleared, 0);
  assert.equal(result.error, '');
});

test('检索执行失败时返回原因，不抛错', async () => {
  const result = await clearAllStagingTags(
    {
      Searches: {
        getByLibrary: () => [
          {
            name: STAGING_SEARCH_NAME,
            search: async () => {
              throw new Error('boom');
            },
          },
        ],
      },
    },
    1,
  );
  assert.equal(result.cleared, 0);
  assert.match(result.error, /boom/);
});
