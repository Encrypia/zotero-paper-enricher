import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudSync } from '../../src/app/cloud-sync.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { HEAD_FILE, readIncrementalRemote } from '../../src/app/cloud-sync-incremental.js';
import { validateSnapshot, type SyncSnapshot } from '../../src/app/cloud-sync-model.js';
import { archiveKey, recordSnapshotKey } from '../../src/app/cloud-record-model.js';
import type { CloudResponse, CloudTransport } from '../../src/app/adapters/cloud-webdav.js';

class MemoryRemote implements CloudTransport {
  identity = 'prune-account';
  files = new Map<string, { body: string; etag: string }>();
  private sequence = 0;
  async request(method: 'GET' | 'PUT' | 'MKCOL' | 'MOVE' | 'DELETE', name: string, body?: string, condition: Record<string, string> = {}): Promise<CloudResponse> {
    const saved = this.files.get(name);
    if (method === 'MKCOL') return this.reply(201);
    if (method === 'GET') return saved ? this.reply(200, saved.body, saved.etag) : this.reply(404);
    if (method === 'PUT') {
      if (condition['If-Match'] && condition['If-Match'] !== saved?.etag) return this.reply(412);
      if (condition['If-None-Match'] === '*' && saved) return this.reply(412);
      const etag = `"${++this.sequence}"`;
      this.files.set(name, { body: body ?? '', etag });
      return this.reply(saved ? 204 : 201, '', etag);
    }
    if (method === 'DELETE') { this.files.delete(name); return this.reply(204); }
    return this.reply(405);
  }
  private reply(status: number, body = '', etag: string | null = null): CloudResponse { return { status, body, etag }; }
  names(kind: 'snapshot' | 'segment'): string[] { return [...this.files.keys()].filter(name => name.startsWith(`${kind}-`)); }
  async readAll(): Promise<SyncSnapshot> {
    const read = await readIncrementalRemote({ transport: this, base: null, revision: null, initialize: true, ensureDirectory: async () => {} });
    return read.data ?? {};
  }
}

function setup(initial: SyncSnapshot) {
  const prefs = createMemoryPrefAccess();
  const remote = new MemoryRemote();
  let data = initial;
  const sync = createCloudSync({
    prefs, expanded: true,
    local: { async capture() { return data; }, async apply(next) { data = next; } },
    connect: async () => remote,
    now: () => '2026-11-10T00:00:00.000Z',
  });
  return { sync, remote, prefs, current: () => data };
}


/** 最小合法的云同步记录（metrics）；归档里的 value 必须本身通过校验。 */
const metricRecord = (value: number) => ({
  kind: 'metrics' as const,
  key: 'issn:1234-5679',
  schemaVersion: '1.3.4',
  updatedAt: '2026-11-09T00:00:00.000Z',
  payload: {
    journalKey: 'issn:1234-5679',
    journal: { issn: '1234-5679', issnL: null, title: 'Example Journal', aliases: [] },
    metrics: [],
    schemaVersion: '1.3.4',
    provenance: { provider: 'test', fetchedAt: '2026-11-09T00:00:00.000Z', schemaVersion: '1.3.4', method: 'api' },
    value,
  },
});
/** 归档键必须是内容哈希，否则快照校验会拒绝。 */
const archiveEntry = (key: string, value: unknown, deleted = false) => {
  // 归档键是「归档后的值」的内容哈希，所以先过一次校验取规范形式。
  const entry = { key, deleted, value: deleted ? null : validateSnapshot({ [key]: value })[key] };
  return { id: archiveKey(key, entry), entry };
};

test('清理冲突归档后云端不再保留归档，并重写为一份新快照', async () => {
  const record = metricRecord(1);
  const recordId = recordSnapshotKey(record.kind, record.key);
  const first = archiveEntry(recordId, metricRecord(0));
  const second = archiveEntry(recordSnapshotKey('citations', 'doi:10.1000/x|citations'), null, true);
  const { sync, remote, current } = setup({
    'ui:batchSize': 5,
    [recordId]: record,
    [first.id]: first.entry,
    [second.id]: second.entry,
  });
  assert.equal((await sync.sync(true)).kind, 'ok', '首次上传应成功');
  const before = await remote.readAll();
  assert.equal(Object.keys(before).filter(key => key.startsWith('archive:')).length, 2);
  const oldSnapshots = remote.names('snapshot');

  const pruned = await sync.pruneArchives();
  assert.equal(pruned.removed, 2);
  assert.ok(pruned.bytes > 0);

  const status = await sync.sync(false);
  assert.equal(status.kind, 'ok');
  const after = await remote.readAll();
  assert.equal(Object.keys(after).filter(key => key.startsWith('archive:')).length, 0, '云端归档应被删除');
  assert.ok(after[recordId], '真实记录必须保留');
  assert.equal(remote.names('segment').length, 0, '重写后不应残留分段');
  assert.equal(remote.names('snapshot').length, 1, '只保留一份快照');
  assert.notEqual(remote.names('snapshot')[0], oldSnapshots[0], '快照应被重写而不是继续沿用大文件');
  assert.equal(Object.keys(current()).filter(key => key.startsWith('archive:')).length, 0, '本机内容也应一致');
});

test('没有冲突归档时清理是空操作，不触发上传', async () => {
  const { sync, remote } = setup({ 'ui:batchSize': 5 });
  assert.equal((await sync.sync(true)).kind, 'ok');
  const names = [...remote.files.keys()].sort();
  const pruned = await sync.pruneArchives();
  assert.deepEqual(pruned, { removed: 0, bytes: 0 });
  assert.deepEqual([...remote.files.keys()].sort(), names);
  assert.ok(remote.files.has(HEAD_FILE));
});

test('归档清理只在同步成功后清除待处理清单，失败可重试', async () => {
  const only = archiveEntry('ui:batchSize', 1);
  const { sync, remote, prefs } = setup({
    'ui:batchSize': 5,
    [only.id]: only.entry,
  });
  await sync.sync(true);
  await sync.pruneArchives();
  const pending = JSON.parse(String(prefs.get('cloudSync.prune')));
  assert.deepEqual(pending, [only.id]);
  const original = remote.request.bind(remote);
  remote.request = async () => ({ status: 500, body: 'server error', etag: null });
  const failed = await sync.sync(false);
  assert.equal(failed.kind, 'error');
  assert.deepEqual(JSON.parse(String(prefs.get('cloudSync.prune'))), [only.id], '失败后保留清单，下一次同步继续尝试');
  remote.request = original;
  assert.equal((await sync.sync(false)).kind, 'ok');
  assert.deepEqual(JSON.parse(String(prefs.get('cloudSync.prune'))), [], '成功后清单清空');
  assert.equal(Object.keys((await remote.readAll())).filter(key => key.startsWith('archive:')).length, 0);
});
