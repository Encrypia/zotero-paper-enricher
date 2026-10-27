import assert from 'node:assert/strict';
import test from 'node:test';
import { createJournalCatalog } from '../../src/app/journal-catalog.js';
import { createMemoryStorageBackend } from '../../src/modules/storage/backend.js';
import { createBackendMetricsStore } from '../../src/app/adapters/optional-stores.js';
import { setup } from '../modules/storage/helpers.js';
import { metric } from '../ui/helpers.js';
import { FakeDocument } from '../ui/helpers/fake-dom.js';
import { summarizeJournal } from '../../src/ui/journal-catalog.js';
import { notFound } from '../../src/contracts/results.js';
import { createZoteroFileBackend } from '../../src/app/adapters/file-backend.js';
import { createFakeZotero } from './helpers/fake-runtime.js';

test('并发与逐条缓存读取共享快照；写入、删除失效，返回值修改不污染索引', async () => {
  const backend = createMemoryStorageBackend();
  const fixture = setup({ backend });
  const journal = { issn: '0028-0836', issnL: null, title: 'Nature', aliases: ['Ｎａｔｕｒｅ Alias'] };
  const save = (value: number) => fixture.storage.writeMetrics({ journalKey: journal.issn, journal, metrics: [metric('jif', null, { journal, value })], schemaVersion: '1.3.3' }, fixture.ctx);
  await save(5);
  let scans = 0;
  const list = backend.listRecords.bind(backend);
  backend.listRecords = async kind => { scans++; return list(kind); };
  const catalog = createJournalCatalog({ backend });
  const results = await Promise.all(Array.from({ length: 100 }, () => catalog.read('nature alias')));
  assert.equal(scans, 1);
  assert.equal(results[0]?.metrics[0]?.value, 5);
  results[0]!.journal!.title = 'Changed by caller';
  results[0]!.metrics[0]!.value = 99;
  assert.equal((await catalog.read('Nature'))?.metrics[0]?.value, 5);
  assert.equal((await catalog.read('Nature'))?.journal?.title, 'Nature');
  const listed = await catalog.list();
  listed[0]!.systemMetrics![0]!.value = 77;
  assert.equal((await catalog.read('Nature'))?.metrics[0]?.value, 5);
  assert.equal(scans, 1);
  await save(6);
  assert.equal((await catalog.read(journal))?.metrics[0]?.value, 6);
  const beforeDelete = scans;
  await backend.deleteRecord('metrics', journal.issn);
  assert.equal(await catalog.read(journal), null);
  assert.equal(scans, beforeDelete + 1);
});

test('落盘失败不发布指标修订，成功写入及删除使修订递增', async () => {
  const zotero = createFakeZotero();
  const backend = createZoteroFileBackend(zotero);
  const value = { kind: 'metrics' as const, key: 'test', payload: {}, schemaVersion: '1.0.0', updatedAt: '2026-10-25T00:00:00Z' };
  const writer = zotero.File!.putContentsAsync!;
  zotero.File!.putContentsAsync = async () => { throw new Error('disk full'); };
  await assert.rejects(backend.putRecord(value), /disk full/);
  assert.equal(backend.metricsRevision, 0);
  zotero.File!.putContentsAsync = writer;
  await backend.putRecord(value);
  assert.equal(backend.metricsRevision, 1);
  await backend.putRecord({ ...value, kind: 'citations' });
  assert.equal(backend.metricsRevision, 1);
  await backend.deleteRecord('metrics', 'test');
  assert.equal(backend.metricsRevision, 2);
});

test('期刊更新全部命中缓存时仍可响应停止事件，最多继续十条', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const doc = new FakeDocument();
  for (const id of ['rows', 'config-status', 'progress', 'btn-reload', 'btn-update-all', 'btn-cancel']) doc.addElement(id);
  const entries = Array.from({ length: 100 }, (_, i) => summarizeJournal(`Journal ${i}`, []));
  let calls = 0;
  const services = { metrics: { lookupJournal: async () => { calls++; return notFound(); } } };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { document: doc.asDomDocument(), arguments: [{ services, catalog: { list: async () => entries, read: async () => null } }] } });
  try {
    await import('../../src/app/windows/journals.js');
    await new Promise(resolve => setTimeout(resolve, 0));
    doc.getElementById('btn-update-all')!.fire('click');
    setTimeout(() => doc.getElementById('btn-cancel')!.fire('click'), 0);
    for (let i = 0; i < 100 && !doc.getElementById('config-status')!.textContent.includes('已停止'); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(doc.getElementById('config-status')!.textContent, /已停止/);
    assert.ok(calls > 0 && calls <= 10, `实际请求 ${calls}`);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('文献读取复用目录，非指标写入不使指标缓存失效，未变化保存不重复复制全表', async () => {
  const backend = createMemoryStorageBackend();
  const fixture = setup({ backend });
  const journal = { issn: '0028-0836', issnL: null, title: 'Nature', aliases: [] };
  const payload = { journalKey: journal.issn, journal, metrics: [metric('jif', null, { journal, value: 5 })], schemaVersion: '1.0.0' };
  await fixture.storage.writeMetrics(payload, fixture.ctx);
  let scans = 0;
  const list = backend.listRecords.bind(backend);
  backend.listRecords = async kind => { scans++; return list(kind); };
  const store = createBackendMetricsStore(backend);
  for (let i = 0; i < 50; i++) assert.equal((await store.readMetrics('Nature', fixture.ctx)).value?.[0]?.value, 5);
  assert.equal(scans, 1);
  const revision = backend.metricsRevision;
  await backend.setSchemaVersion('1.0.0');
  await backend.putRecord({ kind: 'citations', key: 'unrelated', payload: {}, schemaVersion: '1.0.0', updatedAt: fixture.ctx.now() });
  assert.equal(backend.metricsRevision, revision);
  assert.equal((await store.readMetrics('Nature', fixture.ctx)).value?.[0]?.value, 5);
  assert.equal(scans, 1);
  for (let i = 0; i < 20; i++) assert.equal((await fixture.storage.writeMetrics(payload, fixture.ctx)).value?.status, 'skipped');
  assert.equal(scans, 2, '存储层仅在首次读取新修订时复制一次全表');
});
