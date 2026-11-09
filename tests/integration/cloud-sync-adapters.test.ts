import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudSyncData } from '../../src/app/cloud-sync-data.js';
import { createCloudWebDav, describeZoteroWebDav, readZoteroWebDav } from '../../src/app/adapters/cloud-webdav.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { createPrefsSettingsStore } from '../../src/app/adapters/settings-store.js';
import { createPrefsUiPreferenceStore } from '../../src/app/adapters/ui-prefs.js';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero, addMainWindow } from './helpers/fake-runtime.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createFieldSettings, createProviderSetting } from '../../src/contracts/settings.js';
import { createTermLibrary } from '../../src/app/term-library.js';
import { encodeSyncDocument, parseSyncDocument, stable, MAX_SYNC_CHARS, uiFromSnapshot } from '../../src/app/cloud-sync-model.js';
import { contentHash, textSize } from '../../src/app/cloud-sync-incremental.js';
import { createDefaultPreferences } from '../../src/ui/settings-state.js';
import type { RuntimeZotero } from '../../src/app/runtime.js';

function webdavRuntime() {
  const zotero = createFakeZotero(); let reads = 0;
  for (const [key, value] of Object.entries({ protocol: 'webdav', scheme: 'https', url: 'dav.jianguoyun.com/dav', username: 'test-only@example.invalid' })) zotero.Prefs!.set(`sync.storage.${key}`, value);
  Object.assign(zotero, { Sync: { Storage: { Mode: { WebDAV: class { async getPassword() { reads++; return 'test-only-not-a-real-password'; } } } } } });
  return { zotero, reads: () => reads };
}
test('复用 Zotero 配置与异步密码接口，展示配置时不读取密码，不写 Zotero 配置', async () => {
  const { zotero, reads } = webdavRuntime();
  const shown = describeZoteroWebDav(zotero); assert.equal(reads(), 0); assert.equal(shown.directory, 'https://dav.jianguoyun.com/dav/zotero/paper-enricher-sync/'); assert.equal(shown.parentDirectory, 'https://dav.jianguoyun.com/dav/zotero/');
  const saved = [...zotero.savedPrefs.entries()]; const connection = await readZoteroWebDav(zotero);
  assert.equal(reads(), 1); assert.ok(connection.password); assert.deepEqual([...zotero.savedPrefs.entries()], saved);
  assert.ok(!('password' in shown));
});
test('同步目录位于 zotero/ 下，首次建目录时先建父集合', async () => {
  const calls: string[] = [];
  const zotero = { HTTP: { async request(method: string, url: string) { calls.push(`${method} ${url}`); return { status: 405, responseText: '' }; } } };
  const transport = createCloudWebDav(zotero as RuntimeZotero, { directory: 'https://dav.example.invalid/zotero/paper-enricher-sync/', parentDirectory: 'https://dav.example.invalid/zotero/', username: 'test-only', password: 'test-only' });
  await transport.ensureDirectory!();
  assert.deepEqual(calls, ['MKCOL https://dav.example.invalid/zotero/', 'MKCOL https://dav.example.invalid/zotero/paper-enricher-sync/']);
});
test('配置缺失、HTTP、URL 内嵌认证与无密码接口均明确拒绝', async () => {
  const { zotero } = webdavRuntime();
  zotero.Prefs!.set('sync.storage.scheme', 'http'); assert.throws(() => describeZoteroWebDav(zotero));
  zotero.Prefs!.set('sync.storage.scheme', 'https'); zotero.Prefs!.set('sync.storage.url', 'user:pass@example.invalid/dav'); assert.throws(() => describeZoteroWebDav(zotero));
  zotero.Prefs!.set('sync.storage.url', 'example.invalid/dav'); Object.assign(zotero, { Sync: {} }); await assert.rejects(readZoteroWebDav(zotero), /接口/);
});
test('HTTP 适配器使用认证头和条件头、拒绝重定向、异常文本脱敏', async () => {
  let observed: Record<string, unknown> = {};
  const zotero: RuntimeZotero = { HTTP: { async request(method, url, options) {
    observed = { method, url, ...options }; return { status: 200, responseText: '{}', getResponseHeader: () => '"abc"' };
  } } };
  const transport = createCloudWebDav(zotero, { directory: 'https://example.invalid/dav/paper-enricher-sync/', username: '测试', password: 'test-only' });
  const response = await transport.request('PUT', 'settings-v1.json', '{}', { 'If-Match': '"prior"' });
  assert.equal(response.etag, '"abc"'); assert.equal(observed.followRedirects, false); assert.equal(observed.logBodyLength, 0);
  assert.equal((observed.headers as Record<string, string>)['If-Match'], '"prior"');
  assert.equal((observed.headers as Record<string, string>).Authorization, `Basic ${Buffer.from('测试:test-only').toString('base64')}`);
  assert.ok(!(observed.url as string).includes('@'));
  zotero.HTTP!.request = async () => { throw new Error('test-only-private-error-detail'); };
  await assert.rejects(transport.request('GET', 'settings-v1.json'), error => error instanceof Error && !error.message.includes('private-error-detail'));
  zotero.HTTP!.request = async () => ({ status: 200, responseURL: 'https://other.invalid/', responseText: '{}' });
  await assert.rejects(transport.request('GET', 'settings-v1.json'), /重定向/);
});
test('同步格式拒绝超大文件及含认证参数的 AI URL', () => {
  assert.throws(() => parseSyncDocument(' '.repeat(MAX_SYNC_CHARS + 1)), /上限/);
  assert.throws(() => encodeSyncDocument({ 'ui:aiConfig': { providerId: 'custom', baseUrl: 'https://example.invalid/?key=test-only', model: 'm', timeoutMs: 100, maxConcurrency: 1, contextLimitTokens: null } }), /认证信息/);
});
test('大缓存上传按 UTF-8 字节延长时限，v2 回读允许慢速传输', async () => {
  const times: number[] = [];
  const transport = createCloudWebDav({ HTTP: { async request(_method, _url, options) { times.push(Number(options?.timeout)); return { status: 200, responseText: '{}' }; } } }, { directory: 'https://example.invalid/dav/', username: 'test', password: 'test-only' }, 'data-v2.json');
  await transport.request('PUT', 'data-v2.json', '中'.repeat(400000));
  await transport.request('GET', 'data-v2.json');
  assert.ok(times[0]! > 20000); assert.equal(times[1], 120000);
});
test('云端切换 AI 供应商或接口地址时不复用本机旧凭据', () => {
  const local = createDefaultPreferences(); local.aiConfig.credentialRef = 'local-reference';
  const other = { ...local.aiConfig, providerId: 'other', baseUrl: 'https://other.invalid/' };
  assert.equal(uiFromSnapshot({ 'ui:aiConfig': other }, local).aiConfig.credentialRef, null);
});
test('词库恢复与手动编辑共用队列；排队中的本机新增不会丢失', async () => {
  const app = createPaperEnricherApp({ zotero: createFakeZotero(), inMemory: true });
  const prefs = createMemoryPrefAccess(), settings = createPrefsSettingsStore(prefs), preferences = createPrefsUiPreferenceStore(prefs), ctx = createMockJobContext();
  const keywords = app.services.storage.keywords!, library = createTermLibrary(keywords, prefs);
  const adapter = createCloudSyncData({ prefs, settings, preferences, keywords, context: () => ctx, onApplied() {}, exclusive: operation => library.withExclusive(operation) });
  const before = await adapter.capture();
  let release!: () => void; const blocker = new Promise<void>(resolve => { release = resolve; });
  const locked = library.withExclusive(() => blocker); const added = library.add('Laser', ctx);
  const restored = adapter.apply({ ...before, 'term:sers': { term: 'SERS', groups: ['topics'] } }, before);
  release(); await locked; await added;
  await assert.rejects(restored, /本机内容已改变/); assert.equal((await library.list(ctx))[0]!.term, 'Laser');
});
test('真实设置/词库适配器往返：词条别名、待处理新词、开关与 AI 配置；密钥/全文/索引不导出', async () => {
  const app = createPaperEnricherApp({ zotero: createFakeZotero(), inMemory: true });
  const prefs = createMemoryPrefAccess(), settings = createPrefsSettingsStore(prefs), preferences = createPrefsUiPreferenceStore(prefs), ctx = createMockJobContext();
  const keywords = app.services.storage.keywords!, library = createTermLibrary(keywords, prefs);
  await library.add('SERS', ctx); await library.merge('Surface Raman', 'SERS', ctx); library.savePending(['Laser']);
  await settings.writeModule({ moduleId: 'abstract', updatedAt: ctx.now(), fields: [createFieldSettings({ field: 'abstract', enabled: false, providers: [createProviderSetting({ id: 'openalex', label: 'OpenAlex', credentialRef: 'local-credential-reference' })] })] });
  const current = await preferences.read(); await preferences.write({ ...current, batchSize: 13, journalAliases: [{ from: 'Nat', to: 'Nature' }], aiConfig: { ...current.aiConfig, credentialRef: 'local-ai-reference' } });
  prefs.set('agent.clients', 'test-only-local-data'); prefs.set('sources.abstract', 'test-only-source-headers');
  let refreshed = 0;
  const data = createCloudSyncData({ prefs, settings, preferences, keywords, context: () => ctx, onApplied: () => { refreshed++; } });
  const captured = await data.capture(); const serialized = encodeSyncDocument(captured);
  for (const omitted of ['local-credential-reference', 'local-ai-reference', 'test-only-local-data', 'test-only-source-headers', 'evidenceRefs', 'materialHash']) assert.ok(!serialized.includes(omitted));
  const next = parseSyncDocument(serialized); next['ui:batchSize'] = 7; delete next['term:sers'];
  await data.apply(next, captured);
  assert.equal((await preferences.read()).batchSize, 7); assert.equal((await preferences.read()).aiConfig.credentialRef, 'local-ai-reference');
  assert.equal((await settings.readModule('abstract'))!.fields[0]!.providers[0]!.credentialRef, 'local-credential-reference');
  assert.equal((await settings.readModule('abstract'))!.fields[0]!.enabled, false);
  assert.equal((await library.list(ctx)).length, 0); assert.deepEqual(library.pending(), ['Laser']); assert.equal(refreshed, 1);
  assert.equal(prefs.get('agent.clients'), 'test-only-local-data');
  assert.equal(stable(await data.capture()), stable(next));
});
test('应用在已打开主窗口、Zotero 初始化已完成后安装，注册 UI 前恢复云端，无任何 PUT', async () => {
  const { zotero } = webdavRuntime(); addMainWindow(zotero); const calls: string[] = [];
  const snapshot = encodeSyncDocument({ 'ui:batchSize': 21, 'term:sers': { term: 'SERS', groups: ['topics'] } }, 2);
  const head = JSON.stringify({
    format: 'paper-enricher-sync-head', version: 3, revision: 1,
    snapshot: { file: 'snapshot-1-test.json', revision: 1, hash: contentHash(snapshot), size: textSize(snapshot) }, segments: [],
  });
  zotero.HTTP!.request = async (method, url) => {
    calls.push(method);
    assert.match(url, /zotero\/paper-enricher-sync\//);
    if (url.endsWith('/head-v3.json')) return { status: 200, responseText: head, getResponseHeader: () => '"cloud"' };
    if (url.endsWith('/snapshot-1-test.json')) return { status: 200, responseText: snapshot, getResponseHeader: () => '"snapshot"' };
    return { status: 404, responseText: '' };
  };
  const app = createPaperEnricherApp({ zotero }); await app.start();
  try {
    assert.deepEqual(calls, ['GET', 'GET']);
    const handle = (zotero as unknown as { paperEnricherApp: { preferenceStore: { read(): Promise<{ batchSize: number }> } } }).paperEnricherApp;
    assert.equal((await handle.preferenceStore.read()).batchSize, 21);
    assert.equal((await app.services.storage.keywords!.readVocabulary(createMockJobContext())).value!.topics[0]!.term, 'SERS');
    assert.equal(app.cloudSync!.status().kind, 'ok');
  } finally { await app.stop(); }
});
