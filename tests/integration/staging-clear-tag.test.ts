import assert from 'node:assert/strict';
import test from 'node:test';
import { clearStagingItem, STAGING_TAG } from '../../src/app/adapters/staging-search.js';

test('合并完成后会移除待合并标签并保存', async () => {
  let saved = false;
  const item = {
    getTags: () => [{ tag: STAGING_TAG }, { tag: 'other' }],
    removeTag: (tag: string) => tag === STAGING_TAG,
    saveTx: async () => {
      saved = true;
    },
  };
  assert.equal(await clearStagingItem(item), true);
  assert.equal(saved, true);
});

test('没有该标签时不保存、不报错', async () => {
  let saved = false;
  const item = {
    getTags: () => [{ tag: 'other' }],
    removeTag: () => false,
    saveTx: async () => {
      saved = true;
    },
  };
  assert.equal(await clearStagingItem(item), false);
  assert.equal(saved, false);
});

test('对象不支持标签时安全返回 false', async () => {
  assert.equal(await clearStagingItem({}), false);
});
