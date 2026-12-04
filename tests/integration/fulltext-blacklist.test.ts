import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BLACKLIST_PREF,
  SKIP_FAILED_PREF,
  createFulltextBlacklist,
  readSkipFailed,
  writeSkipFailed,
} from '../../src/app/adapters/fulltext-blacklist.js';
import { createMemoryPrefAccess, writeJsonPref } from '../../src/app/adapters/prefs.js';

test('失败黑名单：记录、去重、原因、删除、清空', () => {
  const prefs = createMemoryPrefAccess();
  const blacklist = createFulltextBlacklist(prefs, () => '2026-12-03T00:00:00.000Z');
  const ref = { libraryId: 1, itemKey: 'AAAA1111' };
  assert.equal(blacklist.has(ref), false);
  blacklist.add(ref);
  assert.equal(blacklist.has(ref), true);
  assert.equal(blacklist.size(), 1);
  assert.deepEqual(blacklist.list(), [{ libraryId: 1, itemKey: 'AAAA1111', at: '2026-12-03T00:00:00.000Z', reason: 'cancel' }]);

  // 同一条重复取消只保留一条（时间更新为最后一次，原因覆盖）。
  const later = createFulltextBlacklist(prefs, () => '2026-12-03T01:00:00.000Z');
  later.add(ref, 'doi_not_found');
  assert.equal(later.size(), 1);
  assert.equal(later.list()[0]?.at, '2026-12-03T01:00:00.000Z');
  assert.equal(later.list()[0]?.reason, 'doi_not_found');

  const other = { libraryId: 1, itemKey: 'BBBB2222' };
  later.add(other);
  assert.equal(later.size(), 2);
  later.remove(ref);
  assert.equal(later.has(ref), false);
  assert.equal(later.size(), 1);
  later.clear();
  assert.equal(later.size(), 0);
});

test('黑名单最多保留最近 1000 条（旧的先丢）', () => {
  const prefs = createMemoryPrefAccess();
  const entries = Array.from({ length: 1002 }, (_value, index) => ({ k: `1/K${index}`, at: '' }));
  writeJsonPref(prefs, BLACKLIST_PREF, entries);
  const blacklist = createFulltextBlacklist(prefs);
  blacklist.add({ libraryId: 1, itemKey: 'NEW' });
  assert.equal(blacklist.size(), 1000);
  const keys = blacklist.list().map((entry) => entry.itemKey);
  assert.equal(keys.includes('K0'), false, '最旧的记录被裁掉');
  assert.equal(keys.includes('K2'), false);
  assert.equal(keys.includes('K3'), true);
  assert.equal(keys[keys.length - 1], 'NEW');
});

test('坏数据不炸：非数组、坏条目直接忽略', () => {
  const prefs = createMemoryPrefAccess();
  prefs.set(BLACKLIST_PREF, '{not json');
  const blacklist = createFulltextBlacklist(prefs);
  assert.equal(blacklist.size(), 0);
  blacklist.add({ libraryId: 1, itemKey: 'OK' });
  assert.equal(blacklist.has({ libraryId: 1, itemKey: 'OK' }), true);

  prefs.set(BLACKLIST_PREF, '[null, 42, {"k":""}, {"k":"1/GOOD","at":"t"}]');
  assert.equal(blacklist.size(), 1);
  assert.equal(blacklist.has({ libraryId: 1, itemKey: 'GOOD' }), true);
  assert.equal(blacklist.has({ libraryId: 2, itemKey: 'GOOD' }), false);
});

test('「跳过失败项目」开关默认关闭，写入后可读回', () => {
  const prefs = createMemoryPrefAccess();
  assert.equal(readSkipFailed(prefs), false);
  writeSkipFailed(prefs, true);
  assert.equal(readSkipFailed(prefs), true);
  writeSkipFailed(prefs, false);
  assert.equal(readSkipFailed(prefs), false);
  prefs.set(SKIP_FAILED_PREF, 'not-a-bool');
  assert.equal(readSkipFailed(prefs), false, '坏值按关闭处理，保持原来完整扫描');
});
