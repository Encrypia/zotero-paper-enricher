import assert from 'node:assert/strict';
import test from 'node:test';
import { isStagingItem, registerStagingColumn, STAGING_TAG } from '../../src/app/adapters/staging-column.js';

test('带待合并标签的条目被识别', () => {
  assert.equal(isStagingItem({ getTags: () => [{ tag: STAGING_TAG }] }), true);
  assert.equal(isStagingItem({ tags: [{ tag: 'other' }] }), false);
  assert.equal(isStagingItem(null), false);
});

test('注册列在 Zotero 不支持时安全降级', () => {
  const unregister = registerStagingColumn({});
  assert.equal(typeof unregister, 'function');
  unregister();
});

test('注册列会调用 ItemTreeManager.registerColumns 并在注销时清理', () => {
  const calls: string[] = [];
  const unregister = registerStagingColumn({
    ItemTreeManager: {
      registerColumns: (options: Record<string, unknown>) => { calls.push(String(options.dataKey)); },
      unregisterColumns: (pluginID: string) => { calls.push(`unregister:${pluginID}`); },
    },
  });
  assert.deepEqual(calls, ['peStaging']);
  unregister();
  assert.equal(calls[1], 'unregister:paper-enricher@local.research');
});
