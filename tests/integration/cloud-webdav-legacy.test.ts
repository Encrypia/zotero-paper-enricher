import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudWebDav } from '../../src/app/adapters/cloud-webdav.js';
import { createCloudSync } from '../../src/app/cloud-sync.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { encodeSyncDocument, parseSyncDocument, stable, type SyncSnapshot } from '../../src/app/cloud-sync-model.js';
import type { RuntimeZotero } from '../../src/app/runtime.js';

const BASE = 'https://legacy.invalid/dav/';
const NEW_DIR = `${BASE}zotero/paper-enricher-sync/`;
const OLD_DIR = `${BASE}paper-enricher-sync/`;
const USERNAME = 'test-only';
const legacyBody = encodeSyncDocument({ 'ui:batchSize': 31, 'term:sers': { term: 'SERS', groups: ['topics'] } }, 2);

function dav(allowMove: boolean) {
  const files = new Map<string, { body: string; etag: string }>();
  const calls: Array<{ method: string; url: string }> = [];
  const collections = new Set<string>();
  let revision = 0;
  const zotero: RuntimeZotero = { HTTP: { async request(method, url, input = {}) {
    calls.push({ method, url });
    const reply = (status: number, body = '', etag: string | null = null) =>
      ({ status, responseText: body, responseURL: url, getResponseHeader: () => etag });
    const headers = (input.headers ?? {}) as Record<string, string>;
    if (method === 'MKCOL') { if (collections.has(url)) return reply(405); collections.add(url); return reply(201); }
    if (method === 'GET') {
      const saved = files.get(url);
      if (saved) return reply(200, saved.body, saved.etag);
      const parent = url.slice(0, url.lastIndexOf('/') + 1);
      return reply(collections.has(parent) ? 404 : 409);
    }
    if (method === 'PUT') {
      const saved = files.get(url);
      if (headers['If-Match'] && headers['If-Match'] !== saved?.etag) return reply(412);
      if (headers['If-None-Match'] === '*' && saved) return reply(412);
      files.set(url, { body: String(input.body ?? ''), etag: `"${++revision}"` });
      return reply(saved ? 204 : 201);
    }
    if (method === 'MOVE') {
      const source = files.get(url), destination = headers.Destination!;
      if (!source) return reply(404);
      if (!allowMove) return reply(403);
      if (files.has(destination) && headers.Overwrite === 'F') return reply(409);
      files.set(destination, source); files.delete(url);
      return reply(201);
    }
    if (method === 'DELETE') { files.delete(url); return reply(204); }
    return reply(405);
  } } };
  return { files, calls, zotero };
}

/** A machine that already synced with the old scheme: checkpoint holds a base but no revision. */
function upgradedClient(source: ReturnType<typeof dav>, local: SyncSnapshot, base: SyncSnapshot | null, savedIdentity = NEW_DIR) {
  const checkpoint = base ? { identity: JSON.stringify([savedIdentity, USERNAME]), base } : null;
  const state = new Map<string, unknown>(checkpoint ? [['checkpoint', checkpoint]] : []);
  let data = structuredClone(local);
  const sync = createCloudSync({
    prefs: createMemoryPrefAccess(), expanded: true,
    state: {
      async read(key) { return structuredClone(state.get(key) ?? null); },
      async write(key, value) { state.set(key, structuredClone(value)); },
    },
    connect: async () => createCloudWebDav(source.zotero, {
      directory: NEW_DIR, parentDirectory: `${BASE}zotero/`, legacyDirectory: OLD_DIR,
      username: USERNAME, password: 'not-a-real-password',
    }, 'head-v3.json'),
    local: {
      async capture() { return structuredClone(data); },
      async apply(next, expected) { assert.equal(stable(data), stable(expected)); data = structuredClone(next); },
    },
  });
  return { sync, read: () => data, state };
}

test('旧根目录文件经服务器端 MOVE 迁入 zotero/，不重传大文件', async () => {
  const server = dav(true);
  server.files.set(`${OLD_DIR}data-v2.json`, { body: legacyBody, etag: '"old"' });
  const pc = upgradedClient(server, { 'ui:batchSize': 5 }, { 'ui:batchSize': 5 });
  const status = await pc.sync.sync();
  assert.equal(status.kind, 'ok', `${status.message} :: ${JSON.stringify(server.calls.map(call => `${call.method} ${call.url.replace(BASE, '')}`))}`);
  assert.equal(pc.read()['ui:batchSize'], 31);
  assert.equal(server.files.has(`${OLD_DIR}data-v2.json`), false, '旧文件被移动而非复制');
  const snapshotUrl = [...server.files.keys()].find(url => url.startsWith(`${NEW_DIR}snapshot-`));
  assert.ok(snapshotUrl, '旧文件成为初始快照');
  assert.equal(parseSyncDocument(server.files.get(snapshotUrl!)!.body)['ui:batchSize'], 31);
  assert.ok(server.files.has(`${NEW_DIR}head-v3.json`));
  assert.equal(server.calls.some(call => call.method === 'PUT' && call.url.includes('data-v2.json')), false, '没有重新上传整份旧数据');
  assert.equal((pc.state.get('checkpoint') as { revision?: number }).revision, 1);
});

test('升级前 checkpoint 记的是旧目录身份时，仍采纳旧文件而不是重传整份快照', async () => {
  const server = dav(true);
  server.files.set(`${OLD_DIR}data-v2.json`, { body: legacyBody, etag: '"old"' });
  // 真实升级场景：checkpoint 是换目录**之前**写的，identity 里还是旧目录。
  const pc = upgradedClient(server, { 'ui:batchSize': 5 }, { 'ui:batchSize': 5 }, OLD_DIR);
  const status = await pc.sync.sync();
  assert.equal(status.kind, 'ok', `${status.message} :: ${JSON.stringify(server.calls.map(call => `${call.method} ${call.url.replace(BASE, '')}`))}`);
  assert.equal(pc.read()['ui:batchSize'], 31, '云端内容被采纳');
  assert.equal(server.files.has(`${OLD_DIR}data-v2.json`), false, '旧文件被移动而非复制');
  const snapshotUrl = [...server.files.keys()].find(url => url.startsWith(`${NEW_DIR}snapshot-`));
  assert.ok(snapshotUrl, '旧文件成为新目录下的初始快照');
  assert.equal(
    server.calls.some(call => call.method === 'PUT' && /snapshot-|data-v2\.json|segment-/.test(call.url)),
    false,
    '没有上传任何大文件（只 MOVE 旧正文 + 写小 head）',
  );
  // 采纳后 checkpoint 换成新身份，下一次同步不再走别名。
  const saved = pc.state.get('checkpoint') as { identity: string; revision?: number };
  assert.equal(saved.identity, JSON.stringify([NEW_DIR, USERNAME]));
  assert.equal(saved.revision, 1);
});

test('旧目录已经没有文件时按空云端首次上传，不报"文件已丢失"', async () => {
  const server = dav(true);
  const pc = upgradedClient(server, { 'ui:batchSize': 5 }, { 'ui:batchSize': 5 }, OLD_DIR);
  // 启动时走的是「首次上传 / 立即同步」这条路径（initialize=true）。
  const status = await pc.sync.sync(true);
  assert.equal(status.kind, 'ok', status.message);
  assert.ok(server.files.has(`${NEW_DIR}head-v3.json`));
});

test('服务器不允许 MOVE 时不复制旧文件，保留本机并提示如何处理', async () => {
  const server = dav(false);
  server.files.set(`${OLD_DIR}data-v2.json`, { body: legacyBody, etag: '"old"' });
  const pc = upgradedClient(server, { 'ui:batchSize': 5 }, { 'ui:batchSize': 5 });
  const status = await pc.sync.sync();
  assert.equal(status.kind, 'error');
  // 旧文件还在、但网盘不让移动：说清楚怎么手动搬，避免用户只能选择重传整份数据。
  assert.match(status.message, /网盘不允许移动/);
  assert.match(status.message, /data-v2\.json/);
  assert.equal(pc.read()['ui:batchSize'], 5, '本机数据未被改动');
  assert.equal(server.files.get(`${OLD_DIR}data-v2.json`)!.body, legacyBody, '旧文件保留');
  assert.equal(server.calls.some(call => call.method === 'PUT'), false, '不复制整份旧文件');
  assert.equal(server.files.has(`${NEW_DIR}head-v3.json`), false, '没有在云端留下半成品');
});
