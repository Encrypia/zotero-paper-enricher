import assert from 'node:assert/strict';
import test from 'node:test';
import { createNoteSync } from '../../src/app/note-sync.js';
import { createMemoryStorageBackend } from '../../src/modules/storage/index.js';
import type { StoredRecordEnvelope } from '../../src/modules/storage/index.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { LIBRARY_NOTE_TAG, NOTE_TAG } from '../../src/app/adapters/zotero-note-mirror.js';

const record = (kind: StoredRecordEnvelope['kind'], key: string, payload: unknown, updatedAt = '2026-11-10T00:00:00.000Z'): StoredRecordEnvelope =>
  ({ kind, key, schemaVersion: '1.0.0', updatedAt, payload } as StoredRecordEnvelope);

function fixture() {
  const zotero = createFakeZotero({
    items: [
      { key: 'K1', fields: { title: '一篇论文', DOI: '10.1000/xyz', ISSN: '2041-1723', publicationTitle: 'Nature Communications' } },
      { key: 'K2', fields: { title: '另一篇', DOI: '10.1000/other' } },
    ],
  });
  const backend = createMemoryStorageBackend();
  const sync = createNoteSync({ zotero, backend, enabled: () => true, now: () => '2026-11-10T01:00:00.000Z' });
  return { zotero, backend, sync };
}

test('推送：条目记录写进该条目的唯一笔记，无归属记录进库级笔记', async () => {
  const { zotero, backend, sync } = fixture();
  await backend.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [], countries: [], manualEdited: false } }));
  await backend.putRecord(record('ai_note', '1/K2', { variants: [] }));
  await backend.putRecord(record('citations', 'doi:10.1000/xyz|citations', { format: 'doi-list-v1', direction: 'citations', doiList: ['10.1000/a'] }));
  await backend.putRecord(record('metrics', '2041-1723', { journalKey: '2041-1723', metrics: [] }));
  await backend.putRecord(record('metrics', '9999-9999', { journalKey: '9999-9999', metrics: [] }));

  const stats = await sync.push();
  assert.equal(stats.notes, 3, 'K1 / K2 各一条 + 库级一条');
  assert.equal(stats.orphans, 1, '没有条目的期刊指标算孤儿');
  assert.equal(stats.written, 3);

  const k1 = await zotero.Items!.getByLibraryAndKeyAsync(1, 'K1') as import('../../src/app/runtime.js').RuntimeItem;
  assert.ok(k1);
  const noteIds = k1.getNotes?.() ?? [];
  assert.equal(noteIds.length, 1);
  const note = zotero.Items!.get(noteIds[0]!);
  assert.ok(note && note.getTags().some((entry: { tag: string }) => entry.tag === NOTE_TAG));

  const mirrored = await sync.mirror().read(k1);
  assert.ok(mirrored);
  assert.ok(mirrored.data.records.affiliation, '条目作用域记录在笔记里');
  assert.ok(mirrored.data.records.citations, '按 DOI 匹配到的引文也在同一条笔记里');
  assert.ok(mirrored.data.records.metrics, '按 ISSN 匹配到的指标也在同一条笔记里');

  const again = await sync.push();
  assert.equal(again.written, 0, '内容未变不重写');
  assert.equal(again.skipped, 3);

  const library = await sync.mirror().readLibrary(1);
  assert.ok(library);
  assert.equal(library.note.getTags().some(entry => entry.tag === LIBRARY_NOTE_TAG), true);
  assert.ok(library.data.records.metrics);
});

test('拉取：换一台机器（空库）能从笔记还原全部记录', async () => {
  const { zotero, backend, sync } = fixture();
  await backend.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [{ institutionName: 'Tsinghua' }], countries: ['CN'], manualEdited: false } }));
  await backend.putRecord(record('metrics', '2041-1723', { journalKey: '2041-1723', metrics: [] }));
  await sync.push();

  const fresh = createMemoryStorageBackend();
  const restore = createNoteSync({ zotero, backend: fresh, enabled: () => true, now: () => '2026-11-10T02:00:00.000Z' });
  const stats = await restore.pull();
  assert.equal(stats.notes, 1, '只有 K1 有数据');
  assert.equal(stats.applied, 2);
  const affiliation = await fresh.getRecord('affiliation', '1/K1');
  assert.match(JSON.stringify(affiliation?.payload), /Tsinghua/);
  assert.ok(await fresh.getRecord('metrics', '2041-1723'));

  const second = await restore.pull();
  assert.equal(second.applied, 0, '再拉一次不重复写');
});

test('拉取不覆盖本机更新与人工编辑过的机构', async () => {
  const { zotero, backend, sync } = fixture();
  await backend.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [{ institutionName: '来自笔记' }], countries: [], manualEdited: false } }, '2026-11-10T00:00:00.000Z'));
  await sync.push();

  const local = createMemoryStorageBackend();
  // 本机更旧但是人工编辑：笔记里的自动结果不能覆盖它。
  await local.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [{ institutionName: '本机手改' }], countries: [], manualEdited: true } }, '2026-11-05T00:00:00.000Z'));
  const restore = createNoteSync({ zotero, backend: local, enabled: () => true, now: () => '2026-11-13T00:00:00.000Z' });
  const stats = await restore.pull();
  assert.equal(stats.applied, 0);
  assert.equal(stats.protectedKeys.length, 1);
  const kept = await local.getRecord('affiliation', '1/K1');
  assert.match(JSON.stringify(kept?.payload), /本机手改/);
});

test('摘要记录不写进笔记：正文已在 abstractNote 字段，由 Zotero 自己同步', async () => {
  const { zotero, backend, sync } = fixture();
  await backend.putRecord(record('abstract', '1/K1', { text: '摘要正文', provenance: null }));
  const stats = await sync.push();
  assert.equal(stats.records, 1);
  assert.equal(stats.notes, 0, '只有摘要时不产生笔记');
  const k1 = await zotero.Items!.getByLibraryAndKeyAsync(1, 'K1');
  assert.ok(k1 && (k1.getNotes?.() ?? []).length === 0);
});

test('共享记录只写一份：同一 DOI 的引文图只进 itemKey 最小的那篇笔记', async () => {
  const zotero = createFakeZotero({
    items: [
      { key: 'KB', fields: { title: '后一篇', DOI: '10.1000/shared' } },
      { key: 'KA', fields: { title: '前一篇', DOI: '10.1000/shared' } },
    ],
  });
  const backend = createMemoryStorageBackend();
  const sync = createNoteSync({ zotero, backend, enabled: () => true, now: () => '2026-11-10T01:00:00.000Z' });
  await backend.putRecord(record('citations', 'doi:10.1000/shared|citations', { format: 'doi-list-v1', direction: 'citations', doiList: ['10.1000/x'] }));
  const stats = await sync.push();
  assert.equal(stats.notes, 1, '同一份引文图只写进一条笔记');

  const ka = await zotero.Items!.getByLibraryAndKeyAsync(1, 'KA') as import('../../src/app/runtime.js').RuntimeItem;
  const kb = await zotero.Items!.getByLibraryAndKeyAsync(1, 'KB') as import('../../src/app/runtime.js').RuntimeItem;
  const withData = [ka, kb].filter(item => (item.getNotes?.() ?? []).length > 0);
  assert.equal(withData.length, 1);
  assert.equal(withData[0]!.key, 'KA', '所有者固定为 itemKey 最小的条目');

  // 另一台机器仍然能靠笔记把这份引文图还原回来。
  const restored = createMemoryStorageBackend();
  await createNoteSync({ zotero, backend: restored, enabled: () => true }).pull();
  assert.ok(await restored.getRecord('citations', 'doi:10.1000/shared|citations'));
});

test('清理入口删除本库镜像笔记', async () => {
  const { zotero, backend, sync } = fixture();
  await backend.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [], countries: [], manualEdited: false } }));
  await backend.putRecord(record('metrics', '9999-9999', { journalKey: '9999-9999', metrics: [] }));
  await sync.push();
  const k1 = await zotero.Items!.getByLibraryAndKeyAsync(1, 'K1') as import('../../src/app/runtime.js').RuntimeItem;
  assert.equal((k1.getNotes?.() ?? []).length, 1);
  const removed = await sync.cleanup();
  assert.equal(removed, 2, '条目笔记 + 库级笔记');
  assert.equal((k1.getNotes?.() ?? []).length, 0);
  assert.equal(await sync.mirror().readLibrary(1), null);
});
