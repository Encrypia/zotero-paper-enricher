import assert from 'node:assert/strict';
import test from 'node:test';
import { createNoteSync } from '../../src/app/note-sync.js';
import { createMemoryStorageBackend } from '../../src/modules/storage/index.js';
import type { StoredRecordEnvelope } from '../../src/modules/storage/index.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { NOTE_TAG } from '../../src/app/adapters/zotero-note-mirror.js';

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
  // 模拟偏好存储：增量拉取的版本戳存在这里。
  const store = new Map<string, unknown>();
  const sync = createNoteSync({
    zotero, backend, enabled: () => true, now: () => '2026-11-10T01:00:00.000Z',
    state: { read: async key => store.get(key) ?? null, write: async (key, value) => { store.set(key, value); } },
  });
  return { zotero, backend, sync, store };
}

test('推送：条目记录写进该条目的唯一笔记，无归属记录进库级笔记', async () => {
  const { zotero, backend, sync } = fixture();
  await backend.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [], countries: [], manualEdited: false } }));
  await backend.putRecord(record('ai_note', '1/K2', { variants: [] }));
  await backend.putRecord(record('citations', 'doi:10.1000/xyz|citations', { format: 'doi-list-v1', direction: 'citations', doiList: ['10.1000/a'] }));
  await backend.putRecord(record('metrics', '2041-1723', { journalKey: '2041-1723', metrics: [] }));
  await backend.putRecord(record('metrics', '9999-9999', { journalKey: '9999-9999', metrics: [] }));

  const stats = await sync.pushAll();
  assert.equal(stats.notes, 3, 'K1 / K2 各一条 + 库级一条');
  assert.equal(stats.orphans, 2, '两条期刊指标都进库级期刊信息');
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
  assert.equal(mirrored.data.records.metrics ?? null, null, '指标已改放库级期刊信息');

  const again = await sync.pushAll();
  assert.equal(again.written, 0, '内容未变不重写');
  assert.equal(again.skipped, 3);

  // 库级数据落在容器条目下的子笔记里（期刊信息 / 设置分开）。
  const library = await sync.mirror().readLibrary(1);
  assert.ok(library);
  assert.ok(library.data.records.metrics, '孤儿期刊指标仍在库级数据里');
});

test('增量推送：只重建变更记录所属的笔记，不读全库', async () => {
  const f = fixture();
  const schedule = (f.sync as unknown as { schedule(delayMs?: number, touched?: { kind: string; key: string }): void });
  await f.backend.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [], countries: [], manualEdited: false } }));
  await f.backend.putRecord(record('ai_note', '1/K2', { variants: [] }));
  const first = await f.sync.pushAll();
  assert.equal(first.notes, 2, '首次是全量：K1 / K2 各一条（没有期刊指标时不建库级笔记）');

  // 只改 K1：登记脏记录后再推，应只动 K1 一条笔记。
  await f.backend.putRecord(record(
    'affiliation', '1/K1',
    { affiliation: { institutions: [{ institutionName: '新机构', countryCode: null, countryName: null, rorId: null }], countries: [], manualEdited: true } },
    '2026-11-10T02:00:00.000Z',
  ));
  schedule.schedule(0, { kind: 'affiliation', key: '1/K1' });
  const incremental = await f.sync.push();
  assert.equal(incremental.notes, 1, '增量推送只处理一条笔记');
  assert.equal(incremental.written, 1);
  assert.equal(incremental.orphans, 0, '增量不碰库级期刊笔记');

  const k1 = await f.zotero.Items!.getByLibraryAndKeyAsync(1, 'K1') as import('../../src/app/runtime.js').RuntimeItem;
  const mirrored = await f.sync.mirror().read(k1);
  const affiliation = mirrored?.data.records.affiliation as { payload?: { affiliation?: { manualEdited?: boolean } } } | undefined;
  assert.equal(affiliation?.payload?.affiliation?.manualEdited, true, '变更已写进 K1 的笔记');

  // 脏记录清空后再推，又回到全量（用于孤儿检查）。
  const full = await f.sync.pushAll();
  assert.equal(full.notes, 2, '手动完整推送：仍然只处理应有的两条笔记');
  assert.equal(full.written, 0, '内容未变时不重写');

  // 普通推送在没有脏记录时应什么都不做（全量只能手动触发）。
  const idlePush = await f.sync.push();
  assert.equal(idlePush.notes, 0, '没有变更时不做全量推送');
  assert.equal(idlePush.written, 0);
  assert.equal(idlePush.records, 0);
});

test('拉取也是增量：没变化的笔记不解码', async () => {
  const f = fixture();
  await f.backend.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [], countries: [], manualEdited: false } }));
  await f.backend.putRecord(record('ai_note', '1/K2', { variants: [] }));
  await f.sync.pushAll();

  const firstPull = await f.sync.pull();
  assert.ok(firstPull.notes >= 2, `首次拉取要读到笔记：${firstPull.notes}`);

  // 笔记没变：第二次拉取不解码任何笔记。
  const secondPull = await f.sync.pull();
  assert.equal(secondPull.notes, 0, '没变化就不解码');
  assert.equal(secondPull.applied, 0);

  // 只改 K1 的笔记：下次拉取只读这一条。
  const k1 = await f.zotero.Items!.getByLibraryAndKeyAsync(1, 'K1') as import('../../src/app/runtime.js').RuntimeItem;
  const noteId = (k1.getNotes?.() ?? [])[0]!;
  const note = f.zotero.Items!.get(noteId) as unknown as { getNote?(): string; setNote?(html: string): void; saveTx(): Promise<number> };
  note.setNote?.((note.getNote?.() ?? '').replace('manualEdited&quot;:false', 'manualEdited&quot;:false'));
  await note.saveTx();
  const thirdPull = await f.sync.pull();
  assert.equal(thirdPull.notes, 1, '只解码变化的那一条笔记');
});

test('拉取：换一台机器（空库）能从笔记还原全部记录', async () => {
  const { zotero, backend, sync } = fixture();
  await backend.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [{ institutionName: 'Tsinghua' }], countries: ['CN'], manualEdited: false } }));
  await backend.putRecord(record('metrics', '2041-1723', { journalKey: '2041-1723', metrics: [] }));
  await sync.pushAll();

  const fresh = createMemoryStorageBackend();
  const restore = createNoteSync({ zotero, backend: fresh, enabled: () => true, now: () => '2026-11-10T02:00:00.000Z' });
  const stats = await restore.pull();
  assert.equal(stats.notes, 2, 'K1 条目笔记 + 库级期刊信息');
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
  await sync.pushAll();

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
  const stats = await sync.pushAll();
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
  const stats = await sync.pushAll();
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
  await sync.pushAll();
  const k1 = await zotero.Items!.getByLibraryAndKeyAsync(1, 'K1') as import('../../src/app/runtime.js').RuntimeItem;
  assert.equal((k1.getNotes?.() ?? []).length, 1);
  const removed = await sync.cleanup();
  assert.equal(removed, 2, '条目笔记 + 库级笔记');
  assert.equal((k1.getNotes?.() ?? []).length, 0);
  assert.equal(await sync.mirror().readLibrary(1), null);
});

test('期刊指标全部进库级，不再散落在论文笔记里', async () => {
  const { zotero, backend, sync } = fixture();
  // K1 的 ISSN 就是 2041-1723：以前会被写进 K1 的笔记。
  await backend.putRecord(record('metrics', '2041-1723', { journalKey: '2041-1723', metrics: [] }));
  await sync.pushAll();

  const k1 = await zotero.Items!.getByLibraryAndKeyAsync(1, 'K1') as import('../../src/app/runtime.js').RuntimeItem;
  assert.equal((k1.getNotes?.() ?? []).length, 0, '论文笔记里不应再有指标');

  const library = await sync.mirror().readLibrary(1);
  assert.ok(library, '应写出库级期刊信息');
  assert.ok(library.data.records.metrics, '指标在库级期刊信息里');
});

test('无归属引文不写进笔记，只计入 skippedOrphans', async () => {
  const { backend, sync } = fixture();
  await backend.putRecord(record('citations', 'doi:10.1000/not-in-library|citations', { format: 'doi-list-v1', direction: 'citations', doiList: [] }));
  const stats = await sync.pushAll();
  assert.equal(stats.skippedOrphans, 1);
  assert.equal(stats.notes, 0, '没有任何笔记被写出');
  assert.equal(await sync.mirror().readLibrary(1), null);
});

test('清理无归属记录：删掉 DOI 不在库的引文与条目已删的记录', async () => {
  const { backend, sync } = fixture();
  await backend.putRecord(record('citations', 'doi:10.1000/gone|citations', { format: 'doi-list-v1', direction: 'citations', doiList: [] }));
  await backend.putRecord(record('citations', 'doi:10.1000/xyz|citations', { format: 'doi-list-v1', direction: 'citations', doiList: [] }));
  await backend.putRecord(record('affiliation', '1/NOSUCH', { affiliation: { institutions: [], countries: [], manualEdited: false } }));
  await backend.putRecord(record('metrics', '2041-1723', { journalKey: '2041-1723', metrics: [] }));

  const result = await sync.purgeOrphans();
  assert.equal(result.removed, 2, '只删无归属的两条');
  assert.equal(await backend.getRecord('citations', 'doi:10.1000/gone|citations'), null);
  assert.equal(await backend.getRecord('affiliation', '1/NOSUCH'), null);
  assert.ok(await backend.getRecord('citations', 'doi:10.1000/xyz|citations'), '能匹配条目的引文保留');
  assert.ok(await backend.getRecord('metrics', '2041-1723'), '指标不属于无归属');
});

test('引文 DOI 列表在笔记里压缩为换行字符串，还原后与原数据一致', async () => {
  const { zotero, backend, sync } = fixture();
  const doiList = ['10.1000/a', null, '10.1000/b'];
  await backend.putRecord(record('citations', 'doi:10.1000/xyz|citations', { format: 'doi-list-v1', direction: 'references', doiList }));
  await sync.pushAll();

  const k1 = await zotero.Items!.getByLibraryAndKeyAsync(1, 'K1') as import('../../src/app/runtime.js').RuntimeItem;
  const mirrored = await sync.mirror().read(k1);
  const stored = (mirrored!.data.records.citations as unknown as Record<string, { payload: Record<string, unknown> }>)['doi:10.1000/xyz|citations']!;
  assert.equal(typeof stored.payload.dois, 'string', '笔记里应存换行字符串');
  assert.equal(stored.payload.doiList, undefined, '不应再存 JSON 数组');

  const fresh = createMemoryStorageBackend();
  await createNoteSync({ zotero, backend: fresh, enabled: () => true }).pull();
  const restored = await fresh.getRecord('citations', 'doi:10.1000/xyz|citations');
  assert.deepEqual((restored!.payload as { doiList: Array<string | null> }).doiList, doiList, '还原后 null 也要保留');
});

test('拉取中途失败不推进版本戳：下次仍会重试同一批笔记', async () => {
  const f = fixture();
  await f.backend.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [{ institutionName: 'Tsinghua' }], countries: [], manualEdited: false } }));
  await f.sync.pushAll();

  // 换一台空机器：第一次 putRecord 失败（模拟磁盘/存储异常）。
  const fresh = createMemoryStorageBackend();
  let failNext = true;
  const originalPut = fresh.putRecord.bind(fresh);
  fresh.putRecord = async (envelope) => {
    if (failNext) {
      failNext = false;
      throw new Error('storage unavailable');
    }
    return originalPut(envelope);
  };
  const restore = createNoteSync({
    zotero: f.zotero,
    backend: fresh,
    enabled: () => true,
    now: () => '2026-11-10T03:00:00.000Z',
    state: { read: async key => f.store.get(key) ?? null, write: async (key, value) => { f.store.set(key, value); } },
  });

  await assert.rejects(restore.pull(), /storage unavailable/);
  assert.equal(f.store.get('pullStamps'), undefined, '失败时不得推进版本戳（否则该批笔记会被永久跳过）');

  const retried = await restore.pull();
  assert.equal(retried.applied, 1, '第二次仍会处理同一批笔记');
  assert.ok(f.store.get('pullStamps'), '应用成功后才写入版本戳');
});

test('增量推送找不到宿主时回落全量，不静默丢更新', async () => {
  const f = fixture();
  await f.backend.putRecord(record('affiliation', '1/K1', { affiliation: { institutions: [], countries: [], manualEdited: false } }));
  await f.sync.pushAll();

  // 无归属记录（条目不在库）会让增量推送无法定位宿主 → 应回落全量。
  await f.backend.putRecord(record('affiliation', '1/NOSUCH', { affiliation: { institutions: [], countries: [], manualEdited: false } }));
  (f.sync as unknown as { schedule(delayMs?: number, touched?: { kind: string; key: string }): void })
    .schedule(0, { kind: 'affiliation', key: '1/NOSUCH' });

  const stats = await f.sync.push();
  assert.ok(stats.records >= 2, '回落全量后处理了全部记录');
  assert.equal(stats.skippedOrphans, 1, '无归属记录按全量规则跳过');
  const k1 = await f.zotero.Items!.getByLibraryAndKeyAsync(1, 'K1') as import('../../src/app/runtime.js').RuntimeItem;
  assert.equal((k1.getNotes?.() ?? []).length, 1, '全量重建后条目笔记仍在');
});

test('status 暴露 canonical 相位与待推送数量', async () => {
  const f = fixture();
  assert.deepEqual(f.sync.status(), { phase: 'idle', pendingRerun: false, dirty: 0 });
  (f.sync as unknown as { schedule(delayMs?: number, touched?: { kind: string; key: string }): void })
    .schedule(60_000, { kind: 'affiliation', key: '1/K1' });
  assert.deepEqual(f.sync.status(), { phase: 'idle', pendingRerun: false, dirty: 1 });
});
