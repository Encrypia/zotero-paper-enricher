import assert from 'node:assert/strict';
import test from 'node:test';
import { createNoteMirror, buildNoteData } from '../../src/app/adapters/zotero-note-mirror.js';
import { createNoteSync } from '../../src/app/note-sync.js';
import { createMemoryStorageBackend } from '../../src/modules/storage/index.js';
import type { RuntimeItem } from '../../src/app/runtime.js';
import { createFakeZotero } from './helpers/fake-runtime.js';

function record(key = '1/OLD', updatedAt = '2026-11-10T00:00:00.000Z') {
  return {
    kind: 'affiliation',
    key,
    schemaVersion: '1.0.0',
    updatedAt,
    payload: { affiliation: { institutions: [], countries: [], manualEdited: false } },
  };
}

function noteData(itemKey: string, key: string) {
  return buildNoteData({
    host: { kind: 'item', libraryId: 1, itemKey },
    writtenAt: '2026-11-10T00:00:00.000Z',
    records: [record(key)],
  });
}

/** 模拟 Zotero 合并：把旧条目的笔记改挂到新条目下，并留下 dc:replaces 合并关系。 */
async function mergeInto(
  zotero: ReturnType<typeof createFakeZotero>,
  from: RuntimeItem,
  to: RuntimeItem,
) {
  (to as unknown as { addRelation(predicate: string, object: string): void }).addRelation(
    'dc:replaces',
    `http://zotero.org/users/1/items/${from.key}`,
  );
  const noteId = from.getNotes?.()?.[0];
  assert.ok(typeof noteId === 'number', '应先有一条笔记');
  const note = zotero.Items!.get(noteId) as RuntimeItem & { parentItemID: number | null; saveTx(): Promise<number> };
  note.parentItemID = to.id;
  await note.saveTx();
  return note;
}

test('条目合并后，笔记的宿主 key 按实际父条目补正', async () => {
  const zotero = createFakeZotero({ items: [{ key: 'OLD' }, { key: 'NEW' }] });
  const oldItem = (await zotero.Items!.getByLibraryAndKeyAsync(1, 'OLD')) as RuntimeItem;
  const newItem = (await zotero.Items!.getByLibraryAndKeyAsync(1, 'NEW')) as RuntimeItem;
  const mirror = createNoteMirror(zotero);
  await mirror.write(oldItem, noteData('OLD', '1/OLD'));

  await mergeInto(zotero, oldItem, newItem);

  const repaired = await mirror.repairItemHosts(1);
  assert.equal(repaired.length, 1);
  assert.equal(repaired[0]?.oldItemKey, 'OLD');
  assert.equal(repaired[0]?.newItemKey, 'NEW');
  assert.equal(repaired[0]?.rewritten, true);

  const after = await mirror.read(newItem);
  assert.ok(after);
  assert.equal(after.data.host.itemKey, 'NEW', '笔记里的宿主 key 应指向合并后的条目');

  const again = await mirror.repairItemHosts(1);
  assert.equal(again.length, 1, '合并主条目仍会被列出（供补记录）');
  assert.equal(again[0]?.rewritten, false, '已修正过的不重复改写');
});

test('合并主条目里宿主 key 已一致：只返回数据、不重写笔记；没合并过的条目不处理', async () => {
  const zotero = createFakeZotero({ items: [{ key: 'OLD' }, { key: 'NEW' }, { key: 'PLAIN' }] });
  const newItem = (await zotero.Items!.getByLibraryAndKeyAsync(1, 'NEW')) as RuntimeItem;
  const plain = (await zotero.Items!.getByLibraryAndKeyAsync(1, 'PLAIN')) as RuntimeItem;
  const mirror = createNoteMirror(zotero);
  await mirror.write(newItem, noteData('NEW', '1/NEW'));
  await mirror.write(plain, noteData('PLAIN', '1/PLAIN'));
  (newItem as unknown as { addRelation(predicate: string, object: string): void }).addRelation(
    'dc:replaces',
    'http://zotero.org/users/1/items/OLD',
  );

  const repaired = await mirror.repairItemHosts(1);
  assert.equal(repaired.length, 1, '只有合并主条目会被列出');
  assert.equal(repaired[0]?.rewritten, false);
  assert.equal(repaired[0]?.newItemKey, 'NEW');
  assert.equal(repaired[0]?.data.host.itemKey, 'NEW');
});

test('合并后笔记里的记录补回合并后的条目（合并前挂在本机旧 key 上的数据不再丢）', async () => {
  const zotero = createFakeZotero({ items: [{ key: 'OLD' }, { key: 'NEW' }] });
  const oldItem = (await zotero.Items!.getByLibraryAndKeyAsync(1, 'OLD')) as RuntimeItem;
  const newItem = (await zotero.Items!.getByLibraryAndKeyAsync(1, 'NEW')) as RuntimeItem;
  const backend = createMemoryStorageBackend();
  const sync = createNoteSync({
    zotero,
    backend,
    enabled: () => true,
    now: () => '2026-11-10T01:00:00.000Z',
  });
  await sync.mirror().write(oldItem, noteData('OLD', '1/OLD'));
  await mergeInto(zotero, oldItem, newItem);

  const result = await sync.repairMergedNoteHosts();
  assert.equal(result.repaired, 1, '宿主 key 在合并后被改写成主条目');
  assert.ok(result.restored >= 1, '应把笔记里的记录写回本机存储');

  const restored = (await backend.getRecord('affiliation' as never, '1/NEW')) as { key?: string } | null;
  assert.ok(restored, '记录应落在合并后条目的 key 上');
  assert.equal(restored.key, '1/NEW');
});

test('没有合并过的库：补正为空、不改写任何笔记', async () => {
  const zotero = createFakeZotero({ items: [{ key: 'ONLY' }] });
  const item = (await zotero.Items!.getByLibraryAndKeyAsync(1, 'ONLY')) as RuntimeItem;
  const backend = createMemoryStorageBackend();
  const sync = createNoteSync({ zotero, backend, enabled: () => true, now: () => '2026-11-10T01:00:00.000Z' });
  await sync.mirror().write(item, noteData('ONLY', '1/ONLY'));

  const result = await sync.repairMergedNoteHosts();
  assert.deepEqual(result, { repaired: 0, restored: 0 });
});
