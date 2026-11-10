import assert from 'node:assert/strict';
import test from 'node:test';
import { createNoteSync } from '../../src/app/note-sync.js';
import { createMemoryStorageBackend } from '../../src/modules/storage/index.js';
import type { SyncSnapshot } from '../../src/app/cloud-sync-model.js';
import { createFakeZotero } from './helpers/fake-runtime.js';

/** 最小可用的设置通道：内存里存一份快照，行为与 createCloudSyncData 的 capture/apply 对齐。 */
function settingsChannel(initial: SyncSnapshot) {
  const state = { current: { ...initial } as SyncSnapshot };
  const applied: SyncSnapshot[] = [];
  return {
    state, applied,
    data: {
      capture: async () => ({ ...state.current }),
      apply: async (next: SyncSnapshot, expected: SyncSnapshot) => {
        assert.equal(JSON.stringify({ ...state.current }), JSON.stringify(expected), 'apply 前会校验本机没有变化');
        applied.push({ ...next });
        state.current = { ...next };
      },
    },
  };
}

const baseSettings: SyncSnapshot = {
  'ui:batchSize': 5,
  'module:abstract': { moduleId: 'abstract', updatedAt: '2026-11-01T00:00:00.000Z', fields: [] },
  'term:sers': { term: 'SERS', groups: ['topics'] },
};

function harness(options: { zotero?: ReturnType<typeof createFakeZotero>; store?: Map<string, unknown>; settings?: SyncSnapshot } = {}) {
  const zotero = options.zotero ?? createFakeZotero({ items: [{ key: 'K1', fields: { title: '一篇论文', DOI: '10.1000/xyz' } }] });
  const settings = settingsChannel(options.settings ?? baseSettings);
  const store = options.store ?? new Map<string, unknown>();
  const sync = createNoteSync({
    zotero, backend: createMemoryStorageBackend(), enabled: () => true, now: () => '2026-11-10T05:00:00.000Z',
    settings: settings.data,
    state: { read: async key => store.get(key) ?? null, write: async (key, value) => { store.set(key, value); } },
  });
  return { zotero, settings, sync, store };
}

test('设置写进库级笔记，内容未变不重写', async () => {
  const { sync } = harness();
  const pushed = await sync.pushSettings();
  assert.equal(pushed.written, true);
  const library = await sync.mirror().readLibrary(1);
  assert.ok(library, '应写出库级笔记');
  assert.equal(library.data.settings?.['ui:batchSize'], 5);
  assert.deepEqual(library.data.settings?.['module:abstract'], baseSettings['module:abstract']);
  assert.equal(library.data.settings?.['term:sers'], undefined, '词库已停止同步，不再写进笔记');
  assert.equal(library.data.settings?.pending, undefined, '待处理新词已停止同步');

  const again = await sync.pushSettings();
  assert.equal(again.written, false, '设置未变不应重写笔记');
});

test('换一台没有基线的机器，从笔记拿到设置', async () => {
  const first = harness();
  await first.sync.pushSettings();

  // 新机器：独立的本地状态（没有基线），本机是默认值 batchSize=10。
  const second = harness({ zotero: first.zotero, settings: { 'ui:batchSize': 10 } });
  const pulled = await second.sync.pullSettings();
  assert.equal(pulled.applied, true);
  assert.equal(second.settings.state.current['ui:batchSize'], 5, '本机被合并成笔记里的值');
  assert.equal(second.settings.state.current['term:sers'], undefined, '词库不再随笔记还原');
});

test('只有本机改过时不要被旧笔记改回去', async () => {
  const { sync, settings } = harness();
  await sync.pushSettings();
  settings.state.current = { ...baseSettings, 'ui:batchSize': 42 };
  const pulled = await sync.pullSettings();
  assert.deepEqual(pulled.conflicts, []);
  assert.equal(settings.state.current['ui:batchSize'], 42);
});

test('两端都改同一项：记冲突并保留本机', async () => {
  const { sync, settings } = harness();
  await sync.pushSettings();

  // 另一台机器把 batchSize 改成 99 并写回笔记（基线仍是 5）。
  const library = await sync.mirror().readLibrary(1);
  assert.ok(library);
  await sync.mirror().writeLibrary(1, library.data, { writtenAt: 'remote', settings: { ...baseSettings, 'ui:batchSize': 99 } });

  // 本机也改成 42。
  settings.state.current = { ...baseSettings, 'ui:batchSize': 42 };
  const pulled = await sync.pullSettings();
  assert.deepEqual(pulled.conflicts, ['ui:batchSize']);
  assert.equal(settings.state.current['ui:batchSize'], 42, '冲突时保留本机');
});
