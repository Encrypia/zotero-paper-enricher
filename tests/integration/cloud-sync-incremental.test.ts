import assert from 'node:assert/strict';
import test from 'node:test';
import { readIncrementalRemote, writeIncrementalRemote, compactThreshold, HEAD_FILE, contentHash, textSize, type RemoteRead } from '../../src/app/cloud-sync-incremental.js';
import { encodeSyncDocument, stable, type SyncSnapshot } from '../../src/app/cloud-sync-model.js';
import type { CloudResponse, CloudTransport } from '../../src/app/adapters/cloud-webdav.js';

class Remote implements CloudTransport {
  identity = 'incremental-account';
  files = new Map<string, { body: string; etag: string }>();
  calls: Array<{ method: string; name: string; condition: Record<string, string> }> = [];
  directory?: string;
  revision = 0;
  async request(method: 'GET' | 'PUT' | 'MKCOL' | 'MOVE' | 'DELETE', name: string, body?: string, condition: Record<string, string> = {}): Promise<CloudResponse> {
    this.calls.push({ method, name, condition });
    const saved = this.files.get(name);
    if (method === 'MKCOL') return this.reply(201);
    if (method === 'GET') return saved ? this.reply(200, saved.body, saved.etag) : this.reply(404);
    if (method === 'PUT') {
      if (condition['If-Match'] && condition['If-Match'] !== saved?.etag) return this.reply(412);
      if (condition['If-None-Match'] === '*' && saved) return this.reply(412);
      const etag = `"${++this.revision}"`;
      this.files.set(name, { body: body ?? '', etag });
      return this.reply(saved ? 204 : 201, '', etag);
    }
    if (method === 'DELETE') { this.files.delete(name); return this.reply(204); }
    if (method === 'MOVE') {
      const destination = (condition.Destination ?? '').slice((this.directory ?? '').length);
      const source = this.files.get(name);
      if (!source) return this.reply(404);
      if (this.files.has(destination) && condition.Overwrite === 'F') return this.reply(409);
      this.files.set(destination, source); this.files.delete(name);
      return this.reply(201);
    }
    return this.reply(405);
  }
  reply(status: number, body = '', etag: string | null = null): CloudResponse { return { status, body, etag }; }
  put(name: string, body: string): void { this.files.set(name, { body, etag: `"${++this.revision}"` }); }
  traffic(): Array<{ method: string; name: string }> { return this.calls.map(({ method, name }) => ({ method, name })); }
}

const read = (remote: Remote, base: SyncSnapshot | null, revision: number | null, initialize = true, forceFull = false, fingerprint: string | null = null): Promise<RemoteRead> =>
  readIncrementalRemote({ transport: remote, base, revision, fingerprint, initialize, forceFull, ensureDirectory: async () => {} });
const write = (remote: Remote, data: SyncSnapshot, remoteState: RemoteRead) =>
  writeIncrementalRemote({ transport: remote, data, remote: remoteState, ensureDirectory: async () => {} });

const initial: SyncSnapshot = { 'ui:batchSize': 5, 'ui:usageLimitCharacters': 1000, 'ui:topJournalList': [] };
const changed: SyncSnapshot = { ...initial, 'ui:batchSize': 6 };
const segmentNames = (remote: Remote) => [...remote.files.keys()].filter(name => name.startsWith('segment-'));
const snapshotNames = (remote: Remote) => [...remote.files.keys()].filter(name => name.startsWith('snapshot-'));

test('首次上传只有一个快照和一个小头文件；无变化同步只 GET 头文件', async () => {
  const remote = new Remote();
  const first = await read(remote, null, null);
  const written = await write(remote, initial, first);
  assert.equal(written.head.revision, 1);
  assert.equal(snapshotNames(remote).length, 1);
  assert.equal(segmentNames(remote).length, 0);
  assert.ok(remote.files.has(HEAD_FILE));
  remote.calls = [];
  const next = await read(remote, initial, written.head.revision);
  assert.equal(stable(next.data), stable(initial));
  assert.deepEqual(remote.traffic(), [{ method: 'GET', name: HEAD_FILE }]);
});

test('只改一条时只上传一个小段，不重传快照；另一台只下载该段', async () => {
  const remote = new Remote();
  const first = await read(remote, null, null);
  const base = await write(remote, initial, first);
  remote.calls = [];
  const second = await read(remote, initial, base.head.revision);
  const written = await write(remote, changed, second);
  const puts = remote.calls.filter(call => call.method === 'PUT');
  const segments = puts.filter(call => call.name.startsWith('segment-'));
  assert.equal(segments.length, 1);
  assert.equal(puts.filter(call => call.name.startsWith('snapshot-')).length, 0, 'unchanged snapshot is not uploaded again');
  const segmentName = segments[0]!.name;
  const segmentBody = remote.files.get(segmentName)!.body;
  const delta = JSON.parse(segmentBody) as { changes: Record<string, unknown> };
  assert.deepEqual(Object.keys(delta.changes), ['ui:batchSize']);
  assert.ok(textSize(segmentBody) < textSize(encodeSyncDocument(changed, 2)));
  remote.calls = [];
  const other = await read(remote, initial, base.head.revision);
  assert.equal(stable(other.data), stable(changed));
  assert.deepEqual(remote.traffic(), [{ method: 'GET', name: HEAD_FILE }, { method: 'GET', name: segmentName }]);
  assert.equal(remote.files.get(HEAD_FILE)!.body.includes('segment-'), true);
  assert.equal(written.head.revision, base.head.revision + 1);
});

test('新电脑无基线时下载快照和缺失段，恢复完整数据', async () => {
  const remote = new Remote();
  const first = await read(remote, null, null);
  const base = await write(remote, initial, first);
  const second = await read(remote, initial, base.head.revision);
  await write(remote, changed, second);
  remote.calls = [];
  const fresh = await read(remote, null, null, true);
  assert.equal(stable(fresh.data), stable(changed));
  assert.deepEqual(remote.traffic().map(call => call.method), ['GET', 'GET', 'GET']);
  assert.equal(remote.traffic().some(call => call.name.startsWith('snapshot-')), true);
});

test('删除以段内 null 传播；段损坏停止且不返回旧数据', async () => {
  const remote = new Remote();
  const first = await read(remote, null, null);
  const base = await write(remote, initial, first);
  const second = await read(remote, initial, base.head.revision);
  const withoutTerm = { 'ui:batchSize': 5, 'ui:topJournalList': [] } as SyncSnapshot;
  const written = await write(remote, withoutTerm, second);
  const deleted = await read(remote, initial, base.head.revision);
  assert.equal(stable(deleted.data), stable(withoutTerm));
  const segmentName = segmentNames(remote)[0]!;
  remote.files.set(segmentName, { body: '{"broken":true}', etag: '"broken"' });
  await assert.rejects(() => read(remote, initial, base.head.revision), /校验失败|格式无效/);
  assert.ok(written.head.revision > base.head.revision);
});

test('头文件条件写失败时拒绝覆盖，不产生新的段文件', async () => {
  const remote = new Remote();
  const first = await read(remote, null, null);
  const base = await write(remote, initial, first);
  const stale = await read(remote, initial, base.head.revision);
  const peer = await read(remote, initial, base.head.revision);
  await write(remote, { ...initial, 'ui:batchSize': 7 }, peer);
  const before = segmentNames(remote).length;
  await assert.rejects(() => write(remote, changed, stale), /另一台电脑|重新同步/);
  assert.equal(segmentNames(remote).length, before + 1, 'only this attempt\'s orphan segment is added; head is unchanged');
  const current = await read(remote, null, null, true);
  assert.equal(current.data!['ui:batchSize'], 7);
});

test('达到阈值后压缩为快照并清理旧段，后续仍能恢复', async () => {
  const remote = new Remote();
  const first = await read(remote, null, null);
  let state = await write(remote, { 'ui:batchSize': 1 }, first);
  let data: SyncSnapshot = { 'ui:batchSize': 1 };
  for (let value = 2; value <= 65; value++) {
    const snapshot = await read(remote, data, state.head.revision);
    data = { 'ui:batchSize': value };
    state = await write(remote, data, snapshot);
  }
  assert.equal(state.head.revision, 65);
  assert.equal(state.head.segments.length, 0);
  assert.equal(snapshotNames(remote).length, 1, 'compaction deleted the superseded snapshot');
  assert.equal(segmentNames(remote).length, 0, 'compaction deleted superseded segments');
  const restored = await read(remote, null, null, true);
  assert.equal(stable(restored.data), stable(data));
});

test('压缩阈值随快照大小走，大库不会因为几 MB 改动就整份重传', () => {
  // 小库：保持 4 MB 下限，别因为快照小就频繁压缩。
  assert.equal(compactThreshold(1_000), 4 * 1024 * 1024);
  assert.equal(compactThreshold(4 * 1024 * 1024), 4 * 1024 * 1024);
  // 大库：要求段总量达到快照的一半。
  assert.equal(compactThreshold(12 * 1024 * 1024), 6 * 1024 * 1024);
  assert.equal(compactThreshold(30 * 1024 * 1024), 15 * 1024 * 1024);
});

test('压缩时若快照内容与现有快照完全一致，只清段不重传正文', async () => {
  const remote = new Remote();
  let state = await write(remote, { 'ui:batchSize': 1 }, await read(remote, null, null));
  const beforeSnapshot = snapshotNames(remote);
  assert.equal(beforeSnapshot.length, 1);
  const beforeBody = remote.files.get(beforeSnapshot[0]!)!.body;
  let data: SyncSnapshot = { 'ui:batchSize': 1 };
  // 反复改同一个值 64 次（偶数次 → 最终内容回到快照状态），把段数推到 64 触发压缩。
  for (let index = 0; index < 64; index++) {
    data = { 'ui:batchSize': index % 2 === 0 ? 2 : 1 };
    state = await write(remote, data, await read(remote, data, null, true));
  }
  assert.equal(stable(data), stable({ 'ui:batchSize': 1 }), '最终内容与快照一致');
  assert.equal(state.head.revision, 65);
  assert.equal(state.head.segments.length, 0, '压缩确实发生了（段已清空）');
  assert.equal(snapshotNames(remote).length, 1, '内容相同就没有新增快照文件');
  assert.equal(remote.files.get(beforeSnapshot[0]!)!.body, beforeBody, '旧快照正文未被改写');
  const restored = await read(remote, null, null, true);
  assert.equal(stable(restored.data), stable({ 'ui:batchSize': 1 }));
});
test('旧 data-v2 迁移为初始快照时不重传正文，优先 MOVE 旧文件', async () => {
  const remote = new Remote();
  remote.directory = 'https://dav.example.invalid/zotero/paper-enricher-sync/';
  const legacy = encodeSyncDocument(initial, 2);
  remote.put('data-v2.json', legacy);
  const loaded = await read(remote, null, null, true);
  assert.equal(stable(loaded.data), stable(initial));
  assert.equal(loaded.legacyBody, legacy);
  remote.calls = [];
  const written = await write(remote, initial, loaded);
  assert.equal(written.head.revision, 1);
  assert.equal(remote.calls.filter(call => call.method === 'PUT' && call.name.startsWith('snapshot-')).length, 0);
  assert.equal(remote.calls.some(call => call.method === 'MOVE' && call.name === 'data-v2.json'), true);
  assert.equal(remote.files.has('data-v2.json'), false);
  assert.equal(snapshotNames(remote).length, 1);
});

test('远端被重建（同一 revision、不同快照）时不信任旧基线，重新下载快照', async () => {
  const remote = new Remote();
  const first = await read(remote, null, null);
  const base = await write(remote, initial, first);
  // Another machine wiped the folder and re-created revision 1 with different content.
  for (const name of [...remote.files.keys()]) remote.files.delete(name);
  const snapshot = encodeSyncDocument({ 'ui:batchSize': 88 }, 2);
  remote.put('snapshot-1-other.json', snapshot);
  remote.put(HEAD_FILE, JSON.stringify({
    format: 'paper-enricher-sync-head', version: 3, revision: 1,
    snapshot: { file: 'snapshot-1-other.json', revision: 1, hash: contentHash(snapshot), size: textSize(snapshot) }, segments: [],
  }));
  remote.calls = [];
  const restored = await read(remote, initial, base.head.revision, true, false, base.head.snapshot.hash);
  assert.equal(restored.data!['ui:batchSize'], 88);
  assert.deepEqual(remote.traffic(), [{ method: 'GET', name: HEAD_FILE }, { method: 'GET', name: 'snapshot-1-other.json' }]);
});

test('哈希/大小校验失败时不把段内容应用到本机', async () => {
  const remote = new Remote();
  const first = await read(remote, null, null);
  await write(remote, initial, first);
  const base = await read(remote, initial, 1);
  const segment = '{"format":"paper-enricher-sync-segment","version":3,"revision":2,"changes":{"ui:batchSize":9}}';
  const name = 'segment-2-test.json';
  remote.put(name, segment);
  const head = JSON.parse(remote.files.get(HEAD_FILE)!.body) as { revision: number; snapshot: { file: string; revision: number; hash: string; size: number }; segments: Array<{ file: string; revision: number; hash: string; size: number }> };
  const bad = { ...head, revision: 2, segments: [{ file: name, revision: 2, hash: contentHash(segment), size: textSize(segment) + 1 }] };
  remote.files.set(HEAD_FILE, { body: JSON.stringify(bad), etag: '"bad-head"' });
  await assert.rejects(() => read(remote, initial, base.head!.revision), /校验失败/);
});

test('强制重写快照：一次变更后只剩一份新快照，旧快照与分段被删除', async () => {
  const remote = new Remote();
  const first = await read(remote, null, null);
  const base = await write(remote, initial, first);
  const oldSnapshotNames = snapshotNames(remote);
  const second = await read(remote, initial, base.head.revision);
  const compacted = await writeIncrementalRemote({ transport: remote, data: changed, remote: second, ensureDirectory: async () => {}, compact: true });
  assert.equal(compacted.head.segments.length, 0, '重写后不应再留分段');
  const names = snapshotNames(remote);
  assert.equal(names.length, 1, '只保留一份快照');
  assert.notEqual(names[0], oldSnapshotNames[0], '快照应被重写');
  const reread = await read(remote, null, null);
  assert.equal(stable(reread.data), stable(changed));
});
