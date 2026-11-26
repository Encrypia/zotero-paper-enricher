import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STAGING_SEARCH_NAME,
  STAGING_TAG,
  ensureStagingSearch,
  findStagingSearch,
  markStagingItem,
} from '../../src/app/adapters/staging-search.js';

test('同名保存检索能识别，避免重复创建', () => {
  assert.equal(findStagingSearch([{ name: '其它' }, { name: STAGING_SEARCH_NAME, id: 7 }])?.id, 7);
  assert.equal(findStagingSearch([]), null);
});

test('首次调用创建「全文待合并」检索，条件为标签', async () => {
  const created: Array<{ name?: string; conditions: Array<[string, string, unknown]>; libraryId?: number }> = [];
  class FakeSearch {
    id = 99;
    name?: string;
    libraryId?: number;
    conditions: Array<[string, string, unknown]> = [];
    constructor(libraryId?: number) { this.libraryId = libraryId; }
    setName(name: string) { this.name = name; }
    addCondition(condition: string, operator: string, value: unknown) { this.conditions.push([condition, operator, value]); }
    async saveTx() { created.push({ name: this.name, conditions: this.conditions, libraryId: this.libraryId }); }
  }
  const id = await ensureStagingSearch(
    { Searches: { getByLibrary: () => [] }, Search: FakeSearch },
    1,
  );
  assert.equal(id, 99);
  assert.equal(created.length, 1);
  assert.equal(created[0]!.name, STAGING_SEARCH_NAME);
  assert.deepEqual(created[0]!.conditions, [['tag', 'is', STAGING_TAG]]);
});

test('已存在同名检索时不再创建', async () => {
  let createdCount = 0;
  const id = await ensureStagingSearch(
    {
      Searches: { getByLibrary: () => [{ name: STAGING_SEARCH_NAME, id: 5 }] },
      Search: class { addCondition() {} async saveTx() { createdCount += 1; } },
    },
    1,
  );
  assert.equal(id, 5);
  assert.equal(createdCount, 0);
});

test('打标签失败时返回 false，不抛错', async () => {
  assert.equal(await markStagingItem({}), false);
  let saved = false;
  const ok = await markStagingItem({
    addTag: () => true,
    saveTx: async () => { saved = true; },
  });
  assert.equal(ok, true);
  assert.equal(saved, true);
});

test('Zotero 不支持保存检索时安全返回 null', async () => {
  assert.equal(await ensureStagingSearch({}, 1), null);
});
