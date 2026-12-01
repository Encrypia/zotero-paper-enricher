import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviderError } from '../../src/contracts/errors.js';
import { createMockJobContext, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { failed, notFound, succeeded } from '../../src/contracts/results.js';
import type { StateMarker, StateMarkerStore, WriteOutcome } from '../../src/contracts/storage.js';
import { validateCloudRecord } from '../../src/app/cloud-record-model.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import {
  createMigrationLedger,
  createPrefLedgerStore,
  createStorageLedgerStore,
  MIGRATION_LEDGER_KEY,
  normalizeLedgerSnapshot,
} from '../../src/app/migration-ledger.js';

const provenance = fixtureProvenance();
const ctx = createMockJobContext();

const written = (status: WriteOutcome['status']): WriteOutcome => ({
  status,
  writtenFields: [],
  reason: null,
  conflictPreview: null,
  undoToken: null,
});

/** 内存版状态标记后端：模拟多台设备共享同一份 storage。 */
function fakeMarkerStore(): { state: StateMarkerStore; markers: Map<string, string> } {
  const markers = new Map<string, string>();
  let clock = 0;
  return {
    markers,
    state: {
      async listMarkers() {
        return succeeded<StateMarker[]>(
          [...markers].map(([key, updatedAt]) => ({ key, updatedAt })),
          provenance,
        );
      },
      async writeMarker(key) {
        clock += 1;
        markers.set(key, `2026-01-01T00:00:0${clock}.000Z`);
        return succeeded(written('written'), provenance);
      },
      async readMarker(key) {
        const at = markers.get(key);
        return at ? succeeded<StateMarker>({ key, updatedAt: at }, provenance) : notFound<StateMarker>([], '没有该标记');
      },
      async removeMarker(key) {
        return succeeded(written(markers.delete(key) ? 'written' : 'skipped'), provenance);
      },
    },
  };
}

test('runOnce 幂等：只执行一次并记录完成时间', async () => {
  const prefs = createMemoryPrefAccess();
  let calls = 0;
  const ledger = createMigrationLedger({
    store: createPrefLedgerStore(prefs),
    now: () => '2026-01-01T00:00:00.000Z',
  });

  assert.equal(await ledger.applied('demo'), false);
  assert.equal(await ledger.lastAttempt('demo'), null);
  assert.equal(await ledger.runOnce('demo', () => { calls += 1; }), true);
  assert.equal(await ledger.runOnce('demo', () => { calls += 1; }), false);
  assert.equal(calls, 1);
  assert.equal(await ledger.applied('demo'), true);
  assert.equal(await ledger.lastAttempt('demo'), '2026-01-01T00:00:00.000Z');
});

test('失败只记尝试、不记完成，之后可重试', async () => {
  const prefs = createMemoryPrefAccess();
  let calls = 0;
  const ledger = createMigrationLedger({
    store: createPrefLedgerStore(prefs),
    now: () => '2026-01-02T00:00:00.000Z',
  });

  await assert.rejects(
    ledger.runOnce('boom', () => {
      calls += 1;
      throw new Error('migration failed');
    }),
    /migration failed/,
  );
  assert.equal(await ledger.applied('boom'), false);
  assert.equal(await ledger.lastAttempt('boom'), '2026-01-02T00:00:00.000Z');

  assert.equal(await ledger.runOnce('boom', () => { calls += 1; }), true);
  assert.equal(calls, 2);
  assert.equal(await ledger.applied('boom'), true);
  const snapshot = await ledger.snapshot();
  assert.deepEqual(Object.keys(snapshot.attempted), ['boom']);
});

test('台账跨实例持久：新实例读到已完成状态', async () => {
  const prefs = createMemoryPrefAccess();
  const first = createMigrationLedger({ store: createPrefLedgerStore(prefs) });
  await first.runOnce('persisted', () => undefined);

  const second = createMigrationLedger({ store: createPrefLedgerStore(prefs) });
  assert.equal(await second.applied('persisted'), true);
  assert.equal(
    await second.runOnce('persisted', () => {
      throw new Error('不应重复执行');
    }),
    false,
  );
});

test('prefs 里是版本化 JSON；损坏或版本不符按空台账处理', async () => {
  const broken = createMemoryPrefAccess({ [MIGRATION_LEDGER_KEY]: '{not json' });
  const ledger = createMigrationLedger({ store: createPrefLedgerStore(broken) });
  assert.deepEqual(await ledger.snapshot(), { version: 1, applied: {}, attempted: {} });

  const future = createMemoryPrefAccess({
    [MIGRATION_LEDGER_KEY]: JSON.stringify({ version: 2, applied: { a: '2026-01-01T00:00:00.000Z' } }),
  });
  const upgraded = createMigrationLedger({ store: createPrefLedgerStore(future) });
  assert.equal(await upgraded.applied('a'), false);
});

test('markApplied 用于采纳旧标记，之后 runOnce 跳过', async () => {
  const prefs = createMemoryPrefAccess();
  const ledger = createMigrationLedger({ store: createPrefLedgerStore(prefs) });
  await ledger.markApplied('legacy-done');
  assert.equal(await ledger.applied('legacy-done'), true);
  assert.equal(
    await ledger.runOnce('legacy-done', () => {
      throw new Error('不应执行');
    }),
    false,
  );
});

test('规整时丢弃非法条目与未知版本', () => {
  const snapshot = normalizeLedgerSnapshot({
    version: 1,
    applied: { ok: '2026-01-01T00:00:00.000Z', badNumber: 42, ' ': 'x' },
    attempted: null,
  });
  assert.deepEqual(snapshot, {
    version: 1,
    applied: { ok: '2026-01-01T00:00:00.000Z' },
    attempted: {},
  });
  assert.deepEqual(normalizeLedgerSnapshot({ version: 2 }), { version: 1, applied: {}, attempted: {} });
  assert.deepEqual(normalizeLedgerSnapshot('nonsense'), { version: 1, applied: {}, attempted: {} });
});

test('storage 标记台账：一条迁移一个 key，跨实例读取到并集', async () => {
  const fake = fakeMarkerStore();
  const deviceA = createMigrationLedger({
    store: createStorageLedgerStore({ state: fake.state, createContext: () => ctx }),
  });
  await deviceA.runOnce('note-sync-orphans', () => undefined);
  assert.deepEqual([...fake.markers.keys()].sort(), ['applied:note-sync-orphans', 'attempted:note-sync-orphans']);

  // 另一台设备（共享同一 storage）：读到已完成，并新增自己的迁移。
  const deviceB = createMigrationLedger({
    store: createStorageLedgerStore({ state: fake.state, createContext: () => ctx }),
  });
  assert.equal(await deviceB.applied('note-sync-orphans'), true);
  await deviceB.runOnce('keyword-index-purged', () => undefined);

  // 第三台设备看到两条迁移都已应用（多端新增是并集，而不是互相覆盖）。
  const deviceC = createMigrationLedger({
    store: createStorageLedgerStore({ state: fake.state, createContext: () => ctx }),
  });
  const snapshot = await deviceC.snapshot();
  assert.deepEqual(Object.keys(snapshot.applied).sort(), ['keyword-index-purged', 'note-sync-orphans']);
  assert.equal(
    await deviceC.runOnce('keyword-index-purged', () => {
      throw new Error('不应重复执行');
    }),
    false,
  );
});

test('storage 标记台账：读取失败抛错，不伪装成空台账', async () => {
  const broken: StateMarkerStore = {
    async listMarkers() {
      return failed<StateMarker[]>(createProviderError({ message: '存储损坏', provider: 'storage' }));
    },
    async writeMarker() {
      return succeeded(written('written'), provenance);
    },
    async readMarker() {
      return notFound<StateMarker>([], '无');
    },
    async removeMarker() {
      return succeeded(written('skipped'), provenance);
    },
  };
  const ledger = createMigrationLedger({
    store: createStorageLedgerStore({ state: broken, createContext: () => ctx }),
  });
  await assert.rejects(ledger.applied('x'), /存储损坏/);
});

test('state 记录可跨设备同步，且载荷必须为空、key 必须是台账格式', () => {  const record = validateCloudRecord({
    kind: 'state',
    key: 'applied:note-sync-orphans',
    schemaVersion: '1.0.0',
    updatedAt: '2026-01-01T00:00:00.000Z',
    payload: {},
  });
  assert.equal(record.key, 'applied:note-sync-orphans');
  assert.deepEqual(record.payload, {});
  assert.throws(() =>
    validateCloudRecord({
      kind: 'state',
      key: 'not-a-ledger-key',
      schemaVersion: '1.0.0',
      updatedAt: '2026-01-01T00:00:00.000Z',
      payload: {},
    }),
  );
});

test('attempted 标记按保留期清理，applied 永久保留，失败迁移仍可重试', async () => {
  const prefs = createMemoryPrefAccess();
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  const ledger = createMigrationLedger({
    store: createPrefLedgerStore(prefs),
    now: () => new Date(clock).toISOString(),
  });

  await ledger.runOnce('done-old', () => undefined);
  clock += 1000;
  await assert.rejects(
    ledger.runOnce('failed-old', () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(await ledger.applied('done-old'), true);

  const removed = await ledger.pruneAttemptedBefore('2026-03-01T00:00:00.000Z');
  assert.equal(removed, 2);
  assert.equal(await ledger.lastAttempt('done-old'), null, '尝试时间已清理');
  assert.equal(await ledger.lastAttempt('failed-old'), null);
  assert.equal(await ledger.applied('done-old'), true, '已应用记录不受影响');

  // 清理只影响诊断信息，不改变重试语义。
  assert.equal(await ledger.runOnce('failed-old', () => undefined), true);
  await assert.rejects(ledger.pruneAttemptedBefore('不是时间'), TypeError);
});

test('storage 标记台账清理只删除 attempted，不动 applied 标记', async () => {
  const fake = fakeMarkerStore();
  const ledger = createMigrationLedger({
    store: createStorageLedgerStore({ state: fake.state, createContext: () => ctx }),
    now: () => '2026-01-01T00:00:00.000Z',
  });
  await ledger.runOnce('done', () => undefined);
  assert.deepEqual([...fake.markers.keys()].sort(), ['applied:done', 'attempted:done']);

  const removed = await ledger.pruneAttemptedBefore('2026-06-01T00:00:00.000Z');
  assert.equal(removed, 1);
  assert.deepEqual([...fake.markers.keys()], ['applied:done']);
  assert.equal(await ledger.applied('done'), true);
});
