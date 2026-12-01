import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudSync, SYNC_LIFECYCLE, type SyncLocalData } from '../../src/app/cloud-sync.js';
import { LIFECYCLE_PHASES } from '../../src/contracts/state.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { encodeSyncDocument, mergeSync, parseSyncDocument, stable, type SyncSnapshot } from '../../src/app/cloud-sync-model.js';
import type { CloudTransport, CloudResponse } from '../../src/app/adapters/cloud-webdav.js';

class Dav implements CloudTransport {
  identity = 'fake-https-webdav-account';
  files = new Map<string, { body: string; etag: string }>();
  calls: Array<{ method: string; name: string; condition?: Record<string, string> }> = [];
  revision = 0;
  ignoreConditions = false;
  noEtag = false;
  getStatus: number | null = null;
  onGet: (() => void) | null = null;
  onPut: (() => void) | null = null;
  put(data: SyncSnapshot) { this.files.set('settings-v1.json', { body: encodeSyncDocument(data), etag: `"${++this.revision}"` }); }
  data() { return parseSyncDocument(this.files.get('settings-v1.json')!.body); }
  async request(method: 'GET' | 'PUT' | 'MKCOL', name: string, body?: string, condition: Record<string, string> = {}): Promise<CloudResponse> {
    this.calls.push({ method, name, condition });
    const answer = (status: number, text = '', etag: string | null = null) => ({ status, body: text, etag: this.noEtag ? null : etag });
    if (method === 'MKCOL') return answer(201);
    if (method === 'GET') {
      if (name === 'settings-v1.json') { this.onGet?.(); if (this.getStatus !== null) return answer(this.getStatus); }
      const saved = this.files.get(name); return saved ? answer(200, saved.body, saved.etag) : answer(404);
    }
    if (name === 'settings-v1.json') this.onPut?.();
    const saved = this.files.get(name);
    if (!this.ignoreConditions && ((condition['If-None-Match'] === '*' && saved) || (condition['If-Match'] && condition['If-Match'] !== saved?.etag))) return answer(412);
    const etag = `"${++this.revision}"`; this.files.set(name, { body: body!, etag }); return answer(saved ? 204 : 201, '', etag);
  }
}
function computer(dav: Dav, initial: SyncSnapshot = { 'ui:batchSize': 5 }) {
  let data = structuredClone(initial), applies = 0;
  const prefs = createMemoryPrefAccess();
  const local: SyncLocalData = {
    async capture() { return structuredClone(data); },
    async apply(next, expected) { assert.equal(stable(data), stable(expected)); data = structuredClone(next); applies++; },
  };
  const make = () => createCloudSync({ prefs, local, connect: async () => dav, now: () => '2026-10-26T00:00:00Z' });
  return { prefs, make, read: () => data, change: (next: SyncSnapshot) => { data = structuredClone(next); }, applies: () => applies };
}
const uploads = (dav: Dav) => dav.calls.filter(call => call.method === 'PUT' && call.name === 'settings-v1.json');
/**
 * 同步引擎测试用的「一条设置」。
 *
 * 0.4.24 起词库（`term:` / `alias:` / `pending`）已移除，`validateSnapshot` 会丢弃这些键，
 * 所以这里改用真实存在的界面偏好键。
 */
const SETTING_KEYS = {
  SERS: ['ui:usageLimitCharacters', 1000],
  Raman: ['ui:batchSize', 5],
  Laser: ['ui:topJournalList', ['Nature']],
  New: ['ui:journalAliases', [{ from: 'Nat', to: 'Nature' }]],
} as const;
const term = (name: keyof typeof SETTING_KEYS) => ({ [SETTING_KEYS[name][0]]: SETTING_KEYS[name][1] }) as SyncSnapshot;

test('热安装：Zotero 已完成同步也主动拉取，默认设置零上传，备份本机内容', async () => {
  const dav = new Dav(); dav.put({ 'ui:batchSize': 19, ...term('SERS') });
  const pc = computer(dav); const sync = pc.make();
  assert.equal((await sync.start()).kind, 'ok'); await sync.stop();
  assert.equal(pc.read()['ui:batchSize'], 19); assert.equal(uploads(dav).length, 0);
  assert.equal(JSON.parse(pc.prefs.get('cloudSync.backup') as string).data['ui:batchSize'], 5);
});
test('启动遇到空云端不创建目录、不上传；显式首次上传使用 If-None-Match', async () => {
  const dav = new Dav(), pc = computer(dav), sync = pc.make();
  assert.equal((await sync.sync()).kind, 'empty'); assert.equal(dav.calls.length, 1);
  assert.equal((await sync.sync(true)).kind, 'ok'); assert.equal(uploads(dav)[0]!.condition!['If-None-Match'], '*');
});
test('两电脑离线新增不同词条自动合并；删除词条不复活', async () => {
  const dav = new Dav(), a = computer(dav, term('SERS')), b = computer(dav);
  const sa = a.make(), sb = b.make(); await sa.sync(true); await sb.sync();
  a.change({ ...a.read(), ...term('Raman') }); b.change({ ...b.read(), ...term('Laser') });
  await sa.sync(); await sb.sync(); await sa.sync();
  assert.deepEqual(Object.keys(a.read()).sort(), ['ui:batchSize', 'ui:topJournalList', 'ui:usageLimitCharacters'].sort());
  const deleted = { ...a.read() }; delete deleted['ui:usageLimitCharacters']; a.change(deleted);
  await sa.sync(); await sb.sync(); assert.equal(b.read()['ui:usageLimitCharacters'], undefined);
});
test('同项双端修改暂停、保全两端，显式选云端只解决冲突项', async () => {
  const dav = new Dav(), a = computer(dav), b = computer(dav); const sa = a.make(), sb = b.make();
  await sa.sync(true); await sb.sync(); a.change({ 'ui:batchSize': 7 }); b.change({ 'ui:batchSize': 9, ...term('New') });
  await sa.sync(); const before = uploads(dav).length;
  const conflict = await sb.sync(); assert.equal(conflict.kind, 'conflict'); assert.deepEqual(conflict.conflicts, ['ui:batchSize']);
  assert.equal(b.read()['ui:batchSize'], 9); assert.equal(dav.data()['ui:batchSize'], 7); assert.equal(uploads(dav).length, before);
  assert.equal((await sb.sync(true, 'remote')).kind, 'ok'); assert.equal(b.read()['ui:batchSize'], 7); assert.deepEqual(dav.data()['ui:journalAliases'], [{ from: 'Nat', to: 'Nature' }]);
});
test('冲突也可显式使用本机；重建服务后复用持久化基线', async () => {
  const dav = new Dav(), pc = computer(dav); await pc.make().sync(true);
  pc.change({ 'ui:batchSize': 8 }); dav.put({ 'ui:batchSize': 9 });
  assert.equal((await pc.make().sync(true, 'local')).kind, 'ok'); assert.equal(dav.data()['ui:batchSize'], 8);
});
test('ETag 竞争导致 412，保留本机和对端内容，重试后显示冲突', async () => {
  const dav = new Dav(), pc = computer(dav), sync = pc.make(); await sync.sync(true);
  pc.change({ 'ui:batchSize': 8 }); dav.onPut = () => { dav.put({ 'ui:batchSize': 9 }); dav.onPut = null; };
  assert.equal((await sync.sync()).kind, 'error'); assert.equal(pc.read()['ui:batchSize'], 8); assert.equal(dav.data()['ui:batchSize'], 9);
  assert.equal((await sync.sync()).kind, 'conflict');
});
for (const status of [401, 403, 429, 500]) test(`HTTP ${status} 不当作空云端，不上传或清空本机`, async () => {
  const dav = new Dav(); dav.getStatus = status; const pc = computer(dav);
  assert.equal((await pc.make().sync(true)).kind, 'error'); assert.equal(uploads(dav).length, 0); assert.equal(pc.applies(), 0);
});
test('损坏、未知版本或恶意字段的云端文件全部停止，无上传无应用', async () => {
  for (const body of ['not-json', '{"format":"paper-enricher-sync","version":3,"data":{}}', '{"format":"paper-enricher-sync","version":1,"data":{"agent.clients":[]}}']) {
    const dav = new Dav(); dav.files.set('settings-v1.json', { body, etag: '"1"' }); const pc = computer(dav);
    assert.equal((await pc.make().sync(true)).kind, 'error'); assert.equal(uploads(dav).length, 0); assert.equal(pc.applies(), 0);
  }
});
test('无强 ETag 允许首次恢复，后续禁止上传', async () => {
  const dav = new Dav(); dav.put({ 'ui:batchSize': 7 }); dav.noEtag = true; const pc = computer(dav), sync = pc.make();
  assert.equal((await sync.sync()).kind, 'ok'); pc.change({ 'ui:batchSize': 8 });
  assert.equal((await sync.sync()).kind, 'error'); assert.equal(uploads(dav).length, 0);
});
test('忽略条件头的服务器只碰探测文件，不上传真实设置', async () => {
  const dav = new Dav(); dav.ignoreConditions = true;
  assert.equal((await computer(dav).make().sync(true)).kind, 'error'); assert.equal(uploads(dav).length, 0);
});
test('GET 期间本机修改被保留，不恢复旧快照也不上传', async () => {
  const dav = new Dav(), pc = computer(dav); dav.put({ 'ui:batchSize': 8 }); dav.onGet = () => pc.change({ 'ui:batchSize': 9 });
  assert.equal((await pc.make().sync()).kind, 'error'); assert.equal(pc.read()['ui:batchSize'], 9); assert.equal(uploads(dav).length, 0);
});
test('远端文件丢失不重建；切换网盘账号重新走云端优先恢复', async () => {
  const dav = new Dav(), pc = computer(dav), sync = pc.make(); await sync.sync(true); dav.files.clear();
  assert.equal((await sync.sync(true)).kind, 'error'); dav.identity = 'other-account'; dav.put({ 'ui:batchSize': 12 });
  assert.equal((await sync.sync()).kind, 'ok'); assert.equal(pc.read()['ui:batchSize'], 12);
});
test('关闭同步不访问网络；并发调用共用一个任务', async () => {
  const dav = new Dav(), pc = computer(dav), sync = pc.make(); sync.setEnabled(false);
  assert.equal((await sync.sync()).kind, 'disabled'); assert.equal(dav.calls.length, 0); sync.setEnabled(true);
  const a = sync.sync(true), b = sync.sync(true); assert.equal(a, b); await a; assert.equal(uploads(dav).length, 1);
});
test('删除与另一端编辑同词条构成冲突，不静默丢失', () => {
  assert.deepEqual(mergeSync({ 'ui:batchSize': 5 }, {}, { 'ui:batchSize': 9 }).conflicts, ['ui:batchSize']);
});
test('恢复前备份不被后续无变化同步覆盖；恢复失败不提交基线', async () => {
  const dav = new Dav(); dav.put({ 'ui:batchSize': 12 });
  const pc = computer(dav), sync = pc.make(); await sync.sync(); const backup = pc.prefs.get('cloudSync.backup');
  await sync.sync(); assert.equal(pc.prefs.get('cloudSync.backup'), backup);
  const prefs = createMemoryPrefAccess();
  const failed = createCloudSync({ prefs, connect: async () => dav, local: { async capture() { return { 'ui:batchSize': 5 }; }, async apply() { throw new Error('test-only-write-failure'); } } });
  assert.equal((await failed.sync()).kind, 'error'); assert.equal(prefs.get('cloudSync.checkpoint'), null); assert.ok(prefs.get('cloudSync.backup'));
});
test('SyncStatus 的 phase/outcome/reason 由 kind 派生，词汇与 contracts/state.ts 一致', async () => {
  for (const [kind, lifecycle] of Object.entries(SYNC_LIFECYCLE)) {
    assert.ok((LIFECYCLE_PHASES as readonly string[]).includes(lifecycle.phase), `${kind} 的 phase 必须是 canonical 相位`);
  }

  const dav = new Dav(), pc = computer(dav), sync = pc.make();
  await sync.sync(true);
  const ok = sync.status();
  assert.equal(ok.kind, 'ok');
  assert.equal(ok.phase, 'done');
  assert.equal(ok.outcome, 'success');
  assert.equal(ok.reason, null);
  assert.equal(ok.canResume, false);

  sync.setEnabled(false);
  await sync.sync();
  const disabled = sync.status();
  assert.equal(disabled.kind, 'disabled');
  assert.equal(disabled.phase, 'idle');
  assert.equal(disabled.outcome, 'not_requested');
  assert.equal(disabled.canResume, false);

  // 冲突是“可继续的暂停”，不是失败；空云端与失败分别映射到 done / stopped。
  assert.equal(SYNC_LIFECYCLE.conflict.phase, 'paused');
  assert.equal(SYNC_LIFECYCLE.conflict.reason, 'conflict');
  assert.equal(SYNC_LIFECYCLE.empty.phase, 'done');
  assert.equal(SYNC_LIFECYCLE.error.phase, 'stopped');

  // 失败后的状态：phase stopped + outcome failed，且不提供继续入口。
  const dav2 = new Dav(), pc2 = computer(dav2), sync2 = pc2.make();
  await sync2.sync(true);
  dav2.files.clear();
  await sync2.sync(true);
  const failed = sync2.status();
  assert.equal(failed.kind, 'error');
  assert.equal(failed.phase, 'stopped');
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.canResume, false);
});
