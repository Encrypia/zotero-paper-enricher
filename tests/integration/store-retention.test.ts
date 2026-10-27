import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMemoryStorageBackend } from '../../src/modules/storage/backend.js';
import { createZoteroFileBackend } from '../../src/app/adapters/file-backend.js';
import { pruneExpiredHistory, UNDO_RETENTION_DAYS } from '../../src/app/store-retention.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';

const NOW = '2026-10-27T16:00:00.000Z';
const days = (n: number): string => new Date(Date.parse(NOW) - n * 24 * 60 * 60 * 1000).toISOString();

function record(key: string) {
  return {
    kind: 'citations' as const,
    key,
    schemaVersion: CONTRACTS_VERSION,
    payload: { identity: null, direction: 'references', edges: [], counts: [], coverage: [] },
  };
}

function undoToken(key: string, createdAt: string) {
  return {
    undoToken: `undo-${key}-${createdAt}`,
    kind: 'record' as const,
    createdAt,
    item: null,
    field: null,
    previousValue: null,
    nextValue: null,
    recordKind: 'citations' as const,
    recordKey: key,
    previousRecord: null,
    nextRecord: record(key),
    tag: null,
    tagSnapshots: null,
    createdItem: null,
    itemSnapshot: null,
    collection: null,
    actor: 'plugin' as const,
    clientId: null,
    requestId: null,
    operationId: null,
    consumedAt: null,
  };
}

describe('撤销快照与审计日志的保留期清理', () => {
  it('删掉过期 undo 与老审计日志，但业务记录一条不动', async () => {
    const backend = createMemoryStorageBackend();
    await backend.putRecord(record('doi:keep') as never);
    await backend.putUndo(undoToken('doi:old', days(10)) as never);
    await backend.putUndo(undoToken('doi:new', days(1)) as never);
    await backend.appendHistory('doi:old', { at: days(120), action: 'write_citations', field: null, previousValue: null, newValue: null, undoToken: null, actor: 'plugin', clientId: null, requestId: null, operationId: null } as never);
    await backend.appendHistory('doi:new', { at: days(1), action: 'write_citations', field: null, previousValue: null, newValue: null, undoToken: null, actor: 'plugin', clientId: null, requestId: null, operationId: null } as never);

    const outcome = await pruneExpiredHistory({ backend, now: () => NOW });

    assert.deepEqual(outcome, { undo: 1, history: 1 });
    assert.ok(await backend.getRecord('citations', 'doi:keep'), '引文关系记录必须保留');
    assert.equal(await backend.getUndo(`undo-doi:old-${days(10)}`), null, '过期撤销快照已删除');
    assert.ok(await backend.getUndo(`undo-doi:new-${days(1)}`), '保留近期撤销快照');
    assert.equal((await backend.listHistory('doi:old')).length, 0, '过期审计日志已删除');
    assert.equal((await backend.listHistory('doi:new')).length, 1);
  });

  it('没有过期数据时不写盘（返回 0）', async () => {
    const backend = createMemoryStorageBackend();
    await backend.putUndo(undoToken('doi:fresh', days(1)) as never);
    assert.deepEqual(await pruneExpiredHistory({ backend, now: () => NOW }), { undo: 0, history: 0 });
  });

  it('保留期默认值可覆盖', async () => {
    const backend = createMemoryStorageBackend();
    await backend.putUndo(undoToken('doi:three', days(3)) as never);
    // 默认 7 天：保留
    assert.equal((await pruneExpiredHistory({ backend, now: () => NOW })).undo, 0);
    assert.ok(UNDO_RETENTION_DAYS >= 7);
    // 显式改成 2 天：删除
    assert.equal((await pruneExpiredHistory({ backend, now: () => NOW, undoDays: 2 })).undo, 1);
    assert.equal(await backend.getUndo(`undo-doi:three-${days(3)}`), null);
  });

  it('后端不支持清理时安全跳过', async () => {
    assert.deepEqual(await pruneExpiredHistory({ backend: {} as never, now: () => NOW }), { undo: 0, history: 0 });
  });

  it('文件后端同样只清 undo/history，业务记录保留', async () => {
    const files = new Map<string, string>();
    const zotero = {
      DataDirectory: { dir: '/data' },
      File: {
        async getContentsAsync(path: string) {
          const value = files.get(path);
          if (value === undefined) throw new Error(`文件不存在: ${path}`);
          return value;
        },
        async putContentsAsync(path: string, contents: string) {
          files.set(path, contents);
        },
        async createDirectoryIfMissingAsync() {},
      },
    } as never;
    const backend = createZoteroFileBackend(zotero, { directory: '/data/paper-enricher' });
    await backend.putRecord(record('doi:keep') as never);
    await backend.putUndo(undoToken('doi:old', days(30)) as never);
    await backend.appendHistory('doi:old', { at: days(200), action: 'write_citations', field: null, previousValue: null, newValue: null, undoToken: null, actor: 'plugin', clientId: null, requestId: null, operationId: null } as never);

    const outcome = await pruneExpiredHistory({ backend, now: () => NOW });
    assert.deepEqual(outcome, { undo: 1, history: 1 });
    assert.ok(await backend.getRecord('citations', 'doi:keep'));
    assert.equal(await backend.getUndo(`undo-doi:old-${days(30)}`), null);
  });
});
