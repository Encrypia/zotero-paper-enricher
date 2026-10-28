import assert from 'node:assert/strict';
import test from 'node:test';
import { createZoteroFileBackend } from '../../src/app/adapters/file-backend.js';
import { createStorageActivityStore } from '../../src/app/adapters/agent-store.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import type { StoredRecordEnvelope } from '../../src/modules/storage/index.js';

const record = (key: string): StoredRecordEnvelope => ({ kind: 'provenance', key, payload: { auditId: key }, schemaVersion: '1.0.0', updatedAt: '2026-10-25T00:00:00.000Z' });
test('审计落盘：没有 structuredClone 的插件沙箱仍可保存和重新读取', async () => {
  const zotero = createFakeZotero();
  const original = globalThis.structuredClone;
  try {
    Object.defineProperty(globalThis, 'structuredClone', { value: undefined, configurable: true, writable: true });
    const backend = createZoteroFileBackend(zotero);
    await backend.putRecord(record('audit:one'));
    const reloaded = createZoteroFileBackend(zotero);
    assert.deepEqual(await reloaded.getRecord('provenance', 'audit:one'), record('audit:one'));
  } finally { globalThis.structuredClone = original; }
});
test('审计落盘：主文件写入失败向上传播且内存不提交，下一次仍能写入', async () => {
  const zotero = createFakeZotero();
  const backend = createZoteroFileBackend(zotero);
  await backend.putRecord(record('audit:before'));
  const writer = zotero.File!.putContentsAsync!;
  zotero.File!.putContentsAsync = async (path, data) => {
    if (path.endsWith('store.json')) throw new Error('模拟磁盘写入失败');
    await writer(path, data);
  };
  await assert.rejects(backend.putRecord(record('audit:failed')), /模拟磁盘/);
  assert.equal(await backend.getRecord('provenance', 'audit:failed'), null);
  zotero.File!.putContentsAsync = writer;
  await backend.putRecord(record('audit:after'));
  const reloaded = createZoteroFileBackend(zotero);
  assert.equal(await reloaded.getRecord('provenance', 'audit:failed'), null);
  assert.deepEqual(await reloaded.getRecord('provenance', 'audit:after'), record('audit:after'));
});
test('审计落盘：并发写入串行提交，没有丢失记录', async () => {
  const zotero = createFakeZotero();
  const backend = createZoteroFileBackend(zotero);
  await Promise.all(Array.from({ length: 12 }, (_, i) => backend.putRecord(record(`audit:${i}`))));
  assert.equal((await createZoteroFileBackend(zotero).listRecords()).length, 12);
});

test('浅快照：追加历史落盘失败不污染原数组，外部读取也不能改变已提交记录', async () => {
  const zotero = createFakeZotero();
  const backend = createZoteroFileBackend(zotero);
  await backend.putRecord(record('before'));
  const entry = { at: '2026-10-27T00:00:00Z', action: 'test', summary: 'before', detail: null };
  type Entry = Parameters<typeof backend.appendHistory>[1];
  await backend.appendHistory('scope', entry as unknown as Entry);
  const write = zotero.File!.putContentsAsync!;
  zotero.File!.putContentsAsync = async () => { throw Error('disk failure'); };
  await assert.rejects(backend.appendHistory('scope', { ...entry, summary: 'failed' } as unknown as Entry), /disk failure/);
  assert.equal((await backend.listHistory('scope')).length, 1);
  const read = (await backend.getRecord('provenance','before'))!;
  (read.payload as {auditId:string}).auditId = 'mutated';
  assert.equal(((await backend.getRecord('provenance','before'))!.payload as {auditId:string}).auditId, 'before');
  zotero.File!.putContentsAsync = write;
  await backend.appendHistory('scope', { ...entry, summary: 'after' } as unknown as Entry);
  assert.equal((await createZoteroFileBackend(zotero).listHistory('scope')).length, 2);
});
test('审计落盘：真实适配器不能将磁盘错误报告为审计成功', async () => {
  const zotero = createFakeZotero();
  zotero.File!.putContentsAsync = async () => { throw new Error('不可写'); };
  const activity = createStorageActivityStore(createZoteroFileBackend(zotero));
  await assert.rejects(activity.appendEvent({ auditId: 'audit:test', at: '2026-10-25T00:00:00.000Z', instanceId: 'test', actor: 'agent', clientId: 'test', requestId: null, jobId: null, operationId: null, kind: 'request_accepted', libraryId: 1, itemKey: 'BIB00001', summary: '测试', details: null }), /不可写/);
});
