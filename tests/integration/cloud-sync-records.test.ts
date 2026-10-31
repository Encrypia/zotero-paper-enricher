import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudSync } from '../../src/app/cloud-sync.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { createZoteroFileBackend } from '../../src/app/adapters/file-backend.js';
import { createCloudRecordData, type LibraryMapping } from '../../src/app/cloud-sync-records.js';
import { createCloudSyncState, type CloudSyncState } from '../../src/app/cloud-sync-state.js';
import { recordSnapshotKey, validateCloudRecord } from '../../src/app/cloud-record-model.js';
import { mergeExpandedSync, encodeSyncDocument, parseSyncDocument, stable, type SyncSnapshot } from '../../src/app/cloud-sync-model.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { createKeywordIndex } from '../../src/contracts/keywords.js';
import { createWorkIdentity, createJournalIdentity } from '../../src/contracts/identity.js';
import { createProvenance } from '../../src/contracts/provenance.js';
import type { StoredRecordEnvelope } from '../../src/modules/storage/index.js';
import type { CloudTransport } from '../../src/app/adapters/cloud-webdav.js';

const at = '2026-10-27T00:00:00Z', later = '2026-10-27T01:00:00Z';
const provenance = createProvenance({ provider: 'test', fetchedAt: at });
const state = (): CloudSyncState => { const data = new Map<string, unknown>(); return { async read(key) { return structuredClone(data.get(key) ?? null); }, async write(key, value) { data.set(key, structuredClone(value)); } }; };
const mapping = (local: number): LibraryMapping => ({ toCloud: id => id === local ? 'user:42' : null, toLocal: id => id === 'user:42' ? local : null });
function note(key = 'user:42/ITEM0001', model = 'one', time = at): StoredRecordEnvelope {
  return { kind: 'ai_note', key, updatedAt: time, schemaVersion: '1.2.0', payload: { item: { libraryId: 'user:42', itemKey: 'ITEM0001' }, variants: [{ variant: 'ai_generated', editedAt: null, note: { oneLine: model, problem: null, method: null, keyFindings: [], limitations: [], readingValue: null, unknownFields: [], evidenceRefs: ['evidence-id'], abstractOnly: true, authorClaims: [], aiInterpretation: [], model, promptVersion: 'v1', materialHash: 'hash', generatedAt: time, coverage: 'abstract_only', schemaVersion: '1.2.0' } }], schemaVersion: '1.2.0' } };
}
const snap = (record: StoredRecordEnvelope): SyncSnapshot => ({ [recordSnapshotKey(record.kind, record.key)]: record });
const payload = (record: unknown) => (record as StoredRecordEnvelope).payload as Record<string, unknown>;

test('双端新增模型简记和索引分类词合并，交换两端结果一致', () => {
  const a = snap(note()), b = snap(note(undefined, 'two', later));
  const merged = mergeExpandedSync({}, a, b).data;
  assert.equal((payload(Object.values(merged)[0]).variants as unknown[]).length, 2);
  assert.equal(stable(merged), stable(mergeExpandedSync({}, b, a).data));
  const index = createKeywordIndex({ builtAt: at, materialHash: 'h', provenance });
  const key = 'user:42/ITEM0001', make = (term: string): StoredRecordEnvelope => ({ kind: 'keyword_index', key, schemaVersion: '1.2.0', updatedAt: at, payload: { ...index, metrics: [{ term, normalized: term, language: null, source: 'model', evidenceRefs: [] }] } });
  const result = mergeExpandedSync({}, snap(make('accuracy')), snap(make('recall'))).data;
  assert.equal((payload(Object.values(result)[0]).metrics as unknown[]).length, 2);
});

test('同简记冲突自动收敛并保留双方完整副本；单端删除传播，删除编辑保留内容', () => {
  const base = snap(note()), local = structuredClone(base), remote = structuredClone(base), key = Object.keys(base)[0]!;
  ((payload(local[key]).variants as Array<{ note: { oneLine: string } }>)[0]!).note.oneLine = 'local';
  ((payload(remote[key]).variants as Array<{ note: { oneLine: string } }>)[0]!).note.oneLine = 'remote';
  const merged = mergeExpandedSync(base, local, remote).data;
  assert.equal(Object.keys(merged).filter(k => k.startsWith('archive:')).length, 2);
  assert.equal(stable(merged), stable(mergeExpandedSync(base, remote, local).data));
  assert.equal(mergeExpandedSync(base, {}, base).data[key], undefined);
  const edited = mergeExpandedSync(base, {}, remote).data;
  assert.ok(edited[key]); assert.ok(Object.values(edited).some(v => (v as { deleted?: boolean }).deleted));
  assert.equal(stable(parseSyncDocument(encodeSyncDocument(edited, 2))), stable(edited));
});

test('引文按边和来源合并；总数不相加，游标与抓取进度保持同一来源快照', () => {
  const identity = createWorkIdentity({ doi: '10.1234/main' });
  const make = (doi: string, count: number, fetched: number, time: string): StoredRecordEnvelope => ({ kind: 'citations', key: 'doi:10.1234/main|references', schemaVersion: '1.2.0', updatedAt: time, payload: { identity, direction: 'references', edges: [{ citingWork: identity, citedWork: createWorkIdentity({ doi }), provenance }], counts: [{ provider: 'test', count, fetchedAt: time }], coverage: [{ provider: 'test', fetched, cursor: `cursor-${fetched}`, exhausted: false, truncatedReason: null }], schemaVersion: '1.2.0' } });
  const merged = mergeExpandedSync({}, snap(make('10.1234/a', 10, 20, at)), snap(make('10.1234/b', 8, 10, later))).data;
  const graph = payload(merged[recordSnapshotKey('citations', 'doi:10.1234/main|references')]);
  assert.equal((graph.edges as unknown[]).length, 2);
  assert.equal((graph.counts as Array<{ count: number }>)[0]!.count, 8);
  assert.deepEqual((graph.coverage as unknown[])[0], { provider: 'test', fetched: 20, cursor: 'cursor-20', exhausted: false, truncatedReason: null });
});

test('期刊体系、学科与年份分别合并，匹配证据保留', () => {
  const journal = createJournalIdentity({ issn: '1234-5678' });
  const make = (metricYear: number): StoredRecordEnvelope => ({ kind: 'metrics', key: 'issn:1234-5678', schemaVersion: '1.2.0', updatedAt: at, payload: { journalKey: 'issn:1234-5678', journal, metrics: [{ journal, system: 'jif', metricName: 'JIF', metricYear, publishedVersion: null, subject: null, value: metricYear === 2025 ? 4 : 3, quartile: null, topJournal: null, provenance, matchEvidence: { matchedBy: 'issn', matchedValue: '1234-5678', confidence: 1 }, uncertain: false }], schemaVersion: '1.2.0' } });
  const merged = mergeExpandedSync({}, snap(make(2024)), snap(make(2025))).data;
  const metrics = payload(Object.values(merged)[0]).metrics as Array<{ matchEvidence: { matchedValue: string } }>;
  assert.equal(metrics.length, 2); assert.equal(metrics[0]!.matchEvidence.matchedValue, '1234-5678');
});

test('跨设备不同本地文库编号往返；不导出凭据、全文、任务或历史', async () => {
  const za = createFakeZotero(), zb = createFakeZotero(), ba = createZoteroFileBackend(za), bb = createZoteroFileBackend(zb);
  const local = note('1/ITEM0001'); (local.payload as { item: { libraryId: unknown } }).item.libraryId = 1;
  Object.assign(local.payload as object, { apiKey: 'test-secret', fulltext: 'test-fulltext', password: 'test-password' });
  await ba.putRecord(local); await ba.putRecord({ ...local, kind: 'job', key: 'job1' });
  const a = createCloudRecordData({ backend: ba, mapping: mapping(1), state: state(), now: () => at });
  const b = createCloudRecordData({ backend: bb, mapping: mapping(87), state: state(), now: () => at });
  const cloud = await a.capture(), serialized = encodeSyncDocument(cloud, 2);
  for (const forbidden of ['test-secret','test-fulltext','test-password','job1']) assert.ok(!serialized.includes(forbidden));
  await b.apply(cloud, await b.capture());
  assert.equal(((await bb.getRecord('ai_note', '87/ITEM0001'))!.payload as { item: { libraryId: number } }).item.libraryId, 87);
  assert.equal(stable(await b.capture()), stable(cloud));
});

test('暂不可用的群组记录暂存；身份出现后与本机新增合并而非覆盖', async () => {
  const backend = createZoteroFileBackend(createFakeZotero()), saved = state(); let ready = false;
  const map: LibraryMapping = { toCloud: id => id === 3 ? 'group:77' : null, toLocal: id => ready && id === 'group:77' ? 3 : null };
  const adapter = createCloudRecordData({ backend, mapping: map, state: saved, now: () => at });
  const record = note('group:77/ITEM0001'); (record.payload as { item: { libraryId: unknown } }).item.libraryId = 'group:77';
  const cloud = snap(record); await adapter.apply(cloud, {}); assert.equal((await backend.listRecords()).length, 0);
  const existing = note('3/ITEM0001', 'local'); (existing.payload as { item: { libraryId: unknown } }).item.libraryId = 3;
  await backend.putRecord(existing); ready = true;
  const captured = await adapter.capture(); assert.equal((payload(Object.values(captured)[0]).variants as unknown[]).length, 2);
  assert.equal((payload(await backend.getRecord('ai_note', '3/ITEM0001')).variants as unknown[]).length, 2);
});

test('批量同步 CAS 任一记录被并发编辑则全部拒绝，历史和其他记录保留', async () => {
  const backend = createZoteroFileBackend(createFakeZotero()), a = note('1/A'), b = note('1/B');
  await backend.putRecord(a); await backend.putRecord(b);
  const edited = { ...b, updatedAt: later }; await backend.putRecord(edited);
  await assert.rejects(backend.applySyncRecords!([{ kind: a.kind, key: a.key, expected: a, value: null }, { kind: b.kind, key: b.key, expected: b, value: null }]), /改变/);
  assert.ok(await backend.getRecord('ai_note', a.key)); assert.deepEqual(await backend.getRecord('ai_note', b.key), edited);
});

test('记录 URL 认证信息过滤，云端未知类型和数字本地文库编号拒绝', () => {
  const record = note(); Object.assign(record.payload as object, { sourceUrl: 'https://name:pass@example.invalid/a?api_key=test-only&page=2' });
  const clean = validateCloudRecord(record); assert.equal(payload(clean).sourceUrl, 'https://example.invalid/a?page=2');
  assert.throws(() => validateCloudRecord({ ...record, kind: 'abstract' }));
  (record.payload as { item: { libraryId: unknown } }).item.libraryId = 1; assert.throws(() => validateCloudRecord(record));
});

class Dav implements CloudTransport {
  identity = 'account'; files = new Map<string, { body: string; etag: string }>(); calls: string[] = []; rev = 0;
  async request(method: 'GET'|'PUT'|'MKCOL'|'MOVE'|'DELETE', name: string, body?: string, condition: Record<string,string> = {}) {
    this.calls.push(method + ':' + name);
    const saved = this.files.get(name);
    if (method === 'MKCOL') return { status: 201, body: '', etag: null };
    if (method === 'GET') return saved ? { status: 200, body: saved.body, etag: saved.etag } : { status: 404, body: '', etag: null };
    if (method === 'PUT') {
      if (condition['If-Match'] && condition['If-Match'] !== saved?.etag) return { status: 412, body: '', etag: null };
      if (condition['If-None-Match'] === '*' && saved) return { status: 412, body: '', etag: null };
      const etag = `"${++this.rev}"`; this.files.set(name, { body: body ?? '', etag }); return { status: saved ? 204 : 201, body: '', etag };
    }
    if (method === 'DELETE') { this.files.delete(name); return { status: 204, body: '', etag: null }; }
    return { status: 405, body: '', etag: null };
  }
  put(name: string, body: string) { this.files.set(name, { body, etag: `"${++this.rev}"` }); }
}
function pc(dav: Dav, initial: SyncSnapshot) {
  let data = structuredClone(initial); const saved = state();
  const sync = createCloudSync({ prefs: createMemoryPrefAccess(), expanded: true, state: saved, connect: async () => dav, local: { async capture() { return structuredClone(data); }, async apply(next, expected) { assert.equal(stable(data), stable(expected)); data = structuredClone(next); } } });
  return { sync, read: () => data, change: (next: SyncSnapshot) => { data = next; } };
}
test('升级自动迁移 v1 设置并首次上传记录；新电脑默认值不覆盖云端', async () => {
  const dav = new Dav(), legacy = encodeSyncDocument({ 'ui:batchSize': 19, 'term:sers': { term: 'SERS', groups: ['topics'] } });
  dav.put('settings-v1.json', legacy);
  const a = pc(dav, { 'ui:batchSize': 5, ...snap(note()) });
  assert.equal((await a.sync.start()).kind, 'ok'); await a.sync.stop(); assert.equal(a.read()['ui:batchSize'], 19);
  assert.equal(dav.files.get('settings-v1.json')!.body, legacy);
  const snapshotName = [...dav.files.keys()].find(name => name.startsWith('snapshot-'));
  assert.ok(snapshotName, 'first sync stores one immutable snapshot');
  const saved = parseSyncDocument(dav.files.get(snapshotName!)!.body);
  assert.equal(saved['ui:batchSize'], 19); assert.ok(saved[Object.keys(snap(note()))[0]!]);
  assert.equal(JSON.parse(dav.files.get('head-v3.json')!.body).revision, 1);
  dav.calls = []; const b = pc(dav, { 'ui:batchSize': 5 }); assert.equal((await b.sync.start()).kind, 'ok'); await b.sync.stop();
  assert.equal(b.read()['ui:batchSize'], 19); assert.ok(b.read()[Object.keys(snap(note()))[0]!]);
  assert.deepEqual(dav.calls, ['GET:head-v3.json', `GET:${snapshotName}`]);
});
test('双端周期同步传播新增和删除，无变化不重复上传，冲突副本再次同步收敛', async () => {
  const dav = new Dav(), a = pc(dav, snap(note())), b = pc(dav, {});
  await a.sync.sync(true); await b.sync.sync(true);
  a.change({ ...a.read(), ...snap(note(undefined, 'two', later)) }); b.change({ ...b.read(), ...snap(note(undefined, 'three', later)) });
  assert.equal((await a.sync.sync(true)).kind, 'ok'); assert.equal((await b.sync.sync(true)).kind, 'ok'); await a.sync.sync(true);
  assert.equal(stable(a.read()), stable(b.read())); dav.calls = []; await a.sync.sync(true);
  assert.equal(dav.calls.some(call => call.startsWith('PUT:')), false); assert.deepEqual(dav.calls, ['GET:head-v3.json']);
  const key = Object.keys(snap(note()))[0]!; const next = { ...a.read() }; delete next[key]; a.change(next); await a.sync.sync(true); await b.sync.sync(true); assert.equal(b.read()[key], undefined);
});
test('同步状态损坏或不可读时停止；不能当作首次安装重新上传', async () => {
  const z = createFakeZotero(), saved = createCloudSyncState(z);
  assert.equal(await saved.read('checkpoint'), null);
  await z.File!.putContentsAsync!('/fake/zotero/paper-enricher/cloud-sync-v2-checkpoint.json', 'broken');
  await assert.rejects(saved.read('checkpoint'), /停止/);
  z.File!.getContentsAsync = async () => { throw new Error('access denied'); }; await assert.rejects(saved.read('checkpoint'), /停止/);
});
test('默认开启且每两分钟自动同步；关闭后定时任务不访问网盘', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dav = new Dav(), computer = pc(dav, { 'ui:batchSize': 5 });
  await computer.sync.start(); dav.calls = [];
  t.mock.timers.tick(120000); await computer.sync.sync(true);
  assert.deepEqual(dav.calls, ['GET:head-v3.json']);
  computer.sync.setEnabled(false); dav.calls = []; t.mock.timers.tick(120000);
  await Promise.resolve(); assert.equal(dav.calls.length, 0); await computer.sync.stop();
});
