import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudWebDav } from '../../src/app/adapters/cloud-webdav.js';
import { createCloudSync } from '../../src/app/cloud-sync.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { encodeSyncDocument, parseSyncDocument, type SyncSnapshot } from '../../src/app/cloud-sync-model.js';
import type { RuntimeZotero } from '../../src/app/runtime.js';

let sequence = 0;
function server() {
  const directory = `https://case${++sequence}.invalid/dav/paper-enricher-sync/`;
  const files = new Map<string, { body: string; etag: string }>();
  let revision = 0, directoryExists = false;
  const options = { ignoreMoveCondition: false, ignoreIfMatch: false, noEtag: false, race: false };
  const calls: Array<{ method: string; name: string }> = [];
  const peerBody = encodeSyncDocument({ 'ui:batchSize': 29 });
  const put = (name: string, body: string) => files.set(name, { body, etag: `rawversion${++revision}` });
  const zotero: RuntimeZotero = { HTTP: { async request(method, url, input = {}) {
    const name = url.slice(directory.length), headers = input.headers as Record<string, string>;
    calls.push({ method, name });
    const response = (status: number, body = '', etag: string | null = null) => ({ status, responseText: body, responseURL: url, getResponseHeader: () => options.noEtag ? null : etag });
    if (method === 'MKCOL') { directoryExists = true; return response(201); }
    if (!directoryExists) return response(409);
    const prior = files.get(name);
    if (method === 'GET') return prior ? response(200, prior.body, prior.etag) : response(404);
    if (method === 'PUT') {
      if (!options.ignoreIfMatch && headers['If-Match'] && headers['If-Match'] !== prior?.etag) return response(412);
      // Models Jianguoyun: If-None-Match ignored and opaque ETag not quoted.
      put(name, String(input.body)); return response(prior ? 204 : 201);
    }
    if (method === 'MOVE') {
      const destination = headers.Destination!.slice(directory.length);
      if (options.race && destination === 'settings-v1.json') { put(destination, peerBody); options.race = false; }
      if (!prior) return response(404);
      if (!options.ignoreMoveCondition && headers.Overwrite === 'F' && files.has(destination)) return response(409);
      put(destination, prior.body); files.delete(name); return response(201);
    }
    if (method === 'DELETE') { files.delete(name); return response(204); }
    return response(405);
  } } };
  const connect = async () => createCloudWebDav(zotero, { directory, username: 'test-only', password: 'not-a-real-password' });
  return { files, options, calls, connect, peerBody };
}
function client(source: ReturnType<typeof server>, initial: SyncSnapshot = { 'ui:batchSize': 5 }) {
  let data = initial;
  const sync = createCloudSync({ prefs: createMemoryPrefAccess(), connect: source.connect, local: { async capture() { return data; }, async apply(next) { data = next; } } });
  return { sync, data: () => data, change: (next: SyncSnapshot) => { data = next; } };
}
test('坚果云兼容：无父目录 GET409、手动创建；MOVE 防首次覆盖、原样 ETag 条件更新', async () => {
  const dav = server(), pc = client(dav);
  assert.equal((await pc.sync.sync()).kind, 'error'); assert.equal(dav.files.size, 0);
  assert.equal((await pc.sync.sync(true)).kind, 'ok');
  assert.equal(parseSyncDocument(dav.files.get('settings-v1.json')!.body)['ui:batchSize'], 5);
  assert.equal(dav.files.size, 1, 'unique staging and probe files cleaned');
  pc.change({ 'ui:batchSize': 8 }); assert.equal((await pc.sync.sync()).kind, 'ok');
  assert.equal(parseSyncDocument(dav.files.get('settings-v1.json')!.body)['ui:batchSize'], 8);
  assert.ok(!dav.calls.some(call => call.method === 'DELETE' && call.name === 'settings-v1.json'));
});
test('首次上传 MOVE 前另一电脑创建：拒绝覆盖，下次先恢复对端内容', async () => {
  const dav = server(); dav.options.race = true; const pc = client(dav);
  assert.equal((await pc.sync.sync(true)).kind, 'error'); assert.equal(dav.files.get('settings-v1.json')!.body, dav.peerBody);
  assert.equal(pc.data()['ui:batchSize'], 5);
  assert.equal((await pc.sync.sync()).kind, 'ok'); assert.equal(pc.data()['ui:batchSize'], 29);
});
for (const broken of ['ignoreMoveCondition', 'ignoreIfMatch', 'noEtag'] as const) test(`服务 ${broken} 时探测失败，不写共享设置文件`, async () => {
  const dav = server(); dav.options[broken] = true;
  assert.equal((await client(dav).sync.sync(true)).kind, 'error'); assert.equal(dav.files.has('settings-v1.json'), false);
});
test('新电脑已有默认值仍只 GET 恢复，含原样 ETag 的云端无需重新上传', async () => {
  const dav = server(), original = client(dav, { 'ui:batchSize': 17 }); await original.sync.sync(true);
  const next = client(dav), start = dav.calls.length;
  assert.equal((await next.sync.start()).kind, 'ok'); await next.sync.stop();
  assert.equal(next.data()['ui:batchSize'], 17); assert.deepEqual(dav.calls.slice(start).map(call => call.method), ['GET']);
});
