import assert from 'node:assert/strict';
import test from 'node:test';
import { setup } from './helpers.js';
import { createStorageServices } from '../../../src/modules/storage/service.js';

test('状态标记走 state 记录：写入/读取/列出/删除，载荷为空', async () => {
  const fixture = setup();
  const store = fixture.storage.state!;

  assert.equal((await store.readMarker('applied:demo', fixture.ctx)).status, 'not_found');
  const writtenResult = await store.writeMarker('applied:demo', fixture.ctx);
  assert.equal(writtenResult.value?.status, 'written');

  const read = await store.readMarker('applied:demo', fixture.ctx);
  assert.equal(read.status, 'success');
  assert.equal(read.value?.key, 'applied:demo');
  assert.match(read.value?.updatedAt ?? '', /^\d{4}-\d{2}-\d{2}T/);

  await store.writeMarker('attempted:demo', fixture.ctx);
  const list = await store.listMarkers(fixture.ctx);
  assert.deepEqual((list.value ?? []).map((marker) => marker.key).sort(), ['applied:demo', 'attempted:demo']);

  // 云同步只同步 key 与记录时间：载荷必须是空对象，避免清洗后产生载荷冲突。
  const records = await fixture.backend.listRecords('state');
  assert.equal(records.length, 2);
  assert.ok(
    records.every((record) => Object.keys(record.payload as Record<string, unknown>).length === 0),
    '状态标记载荷必须为空',
  );

  assert.equal((await store.removeMarker('applied:demo', fixture.ctx)).value?.status, 'written');
  assert.equal((await store.removeMarker('applied:demo', fixture.ctx)).value?.status, 'skipped');
  assert.equal((await fixture.backend.listRecords('state')).length, 1);
});

test('状态标记随存储持久化：新建服务实例可读到', async () => {
  const fixture = setup();
  await fixture.storage.state!.writeMarker('applied:persisted', fixture.ctx);
  const next = createStorageServices({
    reader: fixture.zotero,
    writer: fixture.zotero,
    backend: fixture.backend,
  }).storage;
  const read = await next.state!.readMarker('applied:persisted', fixture.ctx);
  assert.equal(read.status, 'success');
  assert.equal(read.value?.key, 'applied:persisted');
});

test('空 key 被拒绝，取消信号不写入', async () => {
  const fixture = setup();
  assert.equal((await fixture.storage.state!.writeMarker('   ', fixture.ctx)).value?.status, 'denied');

  const abort = new AbortController();
  abort.abort();
  fixture.ctx.signal = abort.signal;
  assert.equal((await fixture.storage.state!.writeMarker('applied:x', fixture.ctx)).status, 'cancelled');
  assert.equal((await fixture.backend.listRecords('state')).length, 0);
});
