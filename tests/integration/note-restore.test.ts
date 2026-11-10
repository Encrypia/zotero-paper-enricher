import assert from 'node:assert/strict';
import test from 'node:test';
import { planRestore, type MirroredRecord } from '../../src/app/note-restore.js';
import { buildNoteData, type NoteData } from '../../src/app/adapters/zotero-note-mirror.js';

const record = (patch: Partial<MirroredRecord> = {}): MirroredRecord => ({
  kind: 'affiliation',
  key: '1/K1',
  schemaVersion: '1.0.0',
  updatedAt: '2026-11-10T00:00:00.000Z',
  payload: { affiliation: { institutions: [], countries: [], manualEdited: false } },
  ...patch,
});

const noteOf = (records: Array<{ kind: string; key: string; schemaVersion: string; updatedAt: string; payload: unknown }>, itemKey = 'K1'): NoteData =>
  buildNoteData({ host: { kind: 'item', libraryId: 1, itemKey }, writtenAt: 'now', records });

test('本机没有的记录直接写入', () => {
  const plan = planRestore([noteOf([record()])], []);
  assert.equal(plan.writes.length, 1);
  assert.equal(plan.writes[0]!.kind, 'affiliation');
  assert.deepEqual(plan.conflicts, []);
});

test('本机更新时保留本机，不覆盖', () => {
  const plan = planRestore([noteOf([record({ updatedAt: '2026-11-09T00:00:00.000Z' })])], [record({ updatedAt: '2026-11-10T00:00:00.000Z' })]);
  assert.deepEqual(plan.writes, []);
  assert.equal(plan.kept.length, 1);
});

test('笔记更新时用笔记版本覆盖本机', () => {
  const plan = planRestore([noteOf([record({ updatedAt: '2026-11-11T00:00:00.000Z', payload: { affiliation: { institutions: [{ institutionName: 'A' }], countries: [], manualEdited: false } } })])], [record()]);
  assert.equal(plan.writes.length, 1);
  assert.match(JSON.stringify(plan.writes[0]!.payload), /"A"/);
});

test('同时间不同内容记为冲突，保留本机', () => {
  const plan = planRestore([noteOf([record({ payload: { affiliation: { institutions: [{ institutionName: 'B' }], countries: [], manualEdited: false } } })])], [record()]);
  assert.deepEqual(plan.writes, []);
  assert.equal(plan.conflicts.length, 1);
});

test('本机人工编辑过的机构不被笔记里的自动结果覆盖', () => {
  const manual = record({ payload: { affiliation: { institutions: [{ institutionName: '手改' }], countries: [], manualEdited: true } } });
  const automatic = record({ updatedAt: '2026-11-12T00:00:00.000Z', payload: { affiliation: { institutions: [{ institutionName: '自动' }], countries: [], manualEdited: false } } });
  const plan = planRestore([noteOf([automatic])], [manual]);
  assert.deepEqual(plan.writes, []);
  assert.equal(plan.protectedKeys.length, 1);

  const manualNewer = { ...automatic, payload: { affiliation: { institutions: [{ institutionName: '手改新' }], countries: [], manualEdited: true } } };
  const overwrite = planRestore([noteOf([manualNewer])], [manual]);
  assert.equal(overwrite.writes.length, 1, '两边都是人工编辑时按时间更新');
});

test('共享记录（引文/指标）跨笔记去重，取最新一条', () => {
  const older = noteOf([record({ kind: 'citations', key: 'doi:10.1000/x|citations', updatedAt: '2026-11-01T00:00:00.000Z', payload: { format: 'doi-list-v1', doiList: ['a'] } })], 'K1');
  const newer = noteOf([record({ kind: 'citations', key: 'doi:10.1000/x|citations', updatedAt: '2026-11-05T00:00:00.000Z', payload: { format: 'doi-list-v1', doiList: ['a', 'b'] } })], 'K2');
  const plan = planRestore([older, newer], []);
  assert.equal(plan.writes.length, 1, '同一个键只写一次');
  assert.match(JSON.stringify(plan.writes[0]!.payload), /"b"/);
});

test('内容完全相同不产生写入', () => {
  const plan = planRestore([noteOf([record()])], [record()]);
  assert.deepEqual(plan.writes, []);
  assert.deepEqual(plan.conflicts, []);
});
