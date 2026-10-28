/**
 * 插件自己的持久化后端。
 *
 * 与 Zotero 数据库完全分离：不建表、不写 Zotero 表，因此不随 Zotero 自动同步。
 * 内存实现用于离线开发与测试；落盘后端由 12 在 app 集成时提供同一接口的实现。
 */

import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import type { HistoryEntry, StorageRecordKind } from '../../contracts/storage.js';

export const STORAGE_SCHEMA_VERSION = '1.0.0';
export const RECORD_SCHEMA_VERSION = '1.0.0';
/** 旧版本样例版本号，迁移测试与导入兼容使用。 */
export const LEGACY_SCHEMA_VERSION = '0.9.0';

export interface StoredRecordEnvelope {
  kind: StorageRecordKind;
  key: string;
  schemaVersion: string;
  payload: unknown;
  updatedAt: string;
}

export interface TagSnapshot {
  item: ItemRef;
  previousTags: string[];
  nextTags: string[];
}

export type UndoKind = 'field' | 'record' | 'tags' | 'item' | 'collection';

/**
 * 撤销记录（append-only，不物理删除）。
 *
 * 撤销只允许恢复本插件写入且当前值仍等于插件写入值的内容；
 * 用户之后又改过时一律返回 conflict，不做覆盖。
 */
export interface UndoRecord {
  undoToken: string;
  kind: UndoKind;
  createdAt: string;
  item: ItemRef | null;
  field: string | null;
  previousValue: string | null;
  nextValue: string | null;
  recordKind: StorageRecordKind | null;
  recordKey: string | null;
  previousRecord: StoredRecordEnvelope | null;
  nextRecord: StoredRecordEnvelope | null;
  tag: string | null;
  tagSnapshots: TagSnapshot[];
  createdItem: ItemRef | null;
  itemSnapshot: Record<string, string | null> | null;
  collection: CollectionRef | null;
  actor: HistoryEntry['actor'];
  clientId: string | null;
  requestId: string | null;
  operationId: string | null;
  consumedAt: string | null;
}

export interface StorageBackend {
  getCitationSummary?(key: string): Promise<import('../../contracts/storage.js').StoredCitationSummary | null>;
  appendCitationPage?(record: StoredRecordEnvelope, scope: string, entry: HistoryEntry): Promise<import('../../contracts/storage.js').StoredCitationSummary>;
  /** 可选的后台计算：避免为比较或快照判断将整个大记录搬回界面线程。 */
  recordPayloadMatches?(kind: StorageRecordKind, key: string, payload: unknown): Promise<boolean>;
  canSnapshotRecord?(kind: StorageRecordKind, key: string, payload: unknown, limit: number): Promise<boolean>;
  /** 停止接收请求前等待已排队写入完成。 */
  close?(): Promise<void>;
  readonly id: string;
  /** 仅指标记录提交成功时递增；供内存读索引失效使用，不是业务有效期。 */
  readonly metricsRevision?: number;
  getRecord(kind: StorageRecordKind, key: string, options?: {compactCitations?:boolean}): Promise<StoredRecordEnvelope | null>;
  putRecord(record: StoredRecordEnvelope): Promise<void>;
  deleteRecord(kind: StorageRecordKind, key: string): Promise<boolean>;
  /**
   * 清理过期的撤销快照与审计日志（**不动** `records` 里的业务数据）。
   *
   * `undo` 每条都带一份完整记录副本，`citations` 的一次写入就是整份引文图；
   * 不清理的话 store 会一直涨，最终拖慢每次读写与启动。返回删除条数。
   */
  pruneHistory?(options: { undoBefore: string; historyBefore: string }): Promise<{ undo: number; history: number }>;
  /**
   * 批量删除同一类型的多条记录，返回实际删除条数。
   *
   * 存在的意义是「一次落盘」：文件后端每次 `deleteRecord` 都要重写整份 store，
   * 逐条删除几百个期刊会慢到无法接受；一键清除走这个方法只写一次。
   */
  deleteRecords?(kind: StorageRecordKind, keys: readonly string[]): Promise<number>;
  listRecords(kind?: StorageRecordKind, options?: {compactCitations?:boolean}): Promise<StoredRecordEnvelope[]>;
  appendHistory(scope: string, entry: HistoryEntry): Promise<void>;
  listHistory(scope: string): Promise<HistoryEntry[]>;
  listHistoryScopes(): Promise<string[]>;
  putUndo(record: UndoRecord): Promise<void>;
  getUndo(undoToken: string): Promise<UndoRecord | null>;
  getSchemaVersion(): Promise<string | null>;
  setSchemaVersion(version: string): Promise<void>;
}

export function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

/** 结构比较，用于判断“撤销前当前值是否仍等于插件写入值”。 */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || left === undefined || right === undefined) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => deepEqual(item, right[index]));
  }
  if (typeof left !== 'object' || typeof right !== 'object') return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  if (!leftKeys.every((key, index) => key === rightKeys[index])) return false;
  return leftKeys.every((key) => deepEqual(leftRecord[key], rightRecord[key]));
}

export function recordContentEqual(
  left: StoredRecordEnvelope | null,
  right: StoredRecordEnvelope | null,
): boolean {
  if (!left || !right) return left === right;
  return (
    left.kind === right.kind &&
    left.key === right.key &&
    left.schemaVersion === right.schemaVersion &&
    deepEqual(left.payload, right.payload)
  );
}

export interface MemoryBackendOptions {
  id?: string;
  schemaVersion?: string | null;
  records?: readonly StoredRecordEnvelope[];
}

function recordMapKey(kind: StorageRecordKind, key: string): string {
  return `${kind}\u0000${key}`;
}

export function createMemoryStorageBackend(options: MemoryBackendOptions = {}): StorageBackend {
  const records = new Map<string, StoredRecordEnvelope>();
  const history = new Map<string, HistoryEntry[]>();
  const undoRecords = new Map<string, UndoRecord>();
  let schemaVersion: string | null = options.schemaVersion ?? null;
  let metricsRevision = 0;

  for (const record of options.records ?? []) {
    records.set(recordMapKey(record.kind, record.key), cloneValue(record));
  }

  return {
    id: options.id ?? 'memory',
    get metricsRevision() { return metricsRevision; },
    async getRecord(kind, key) {
      const found = records.get(recordMapKey(kind, key));
      return found ? cloneValue(found) : null;
    },
    async putRecord(record) {
      records.set(recordMapKey(record.kind, record.key), cloneValue(record));
      if (record.kind === 'metrics') metricsRevision++;
    },
    async deleteRecord(kind, key) {
      const deleted = records.delete(recordMapKey(kind, key));
      if (deleted && kind === 'metrics') metricsRevision++;
      return deleted;
    },
    async deleteRecords(kind, keys) {
      let removed = 0;
      for (const key of keys) if (records.delete(recordMapKey(kind, key))) removed += 1;
      if (removed && kind === 'metrics') metricsRevision++;
      return removed;
    },
    async pruneHistory(options) {
      let undoRemoved = 0;
      for (const [token, record] of [...undoRecords]) {
        if (record.createdAt < options.undoBefore) { undoRecords.delete(token); undoRemoved += 1; }
      }
      let historyRemoved = 0;
      for (const [scope, entries] of [...history]) {
        const kept = entries.filter((entry) => entry.at >= options.historyBefore);
        historyRemoved += entries.length - kept.length;
        if (kept.length) history.set(scope, kept);
        else history.delete(scope);
      }
      return { undo: undoRemoved, history: historyRemoved };
    },
    async listRecords(kind) {
      const all = [...records.values()];
      const filtered = kind ? all.filter((record) => record.kind === kind) : all;
      return filtered
        .slice()
        .sort((left, right) => left.kind.localeCompare(right.kind) || left.key.localeCompare(right.key))
        .map(cloneValue);
    },
    async appendHistory(scope, entry) {
      const entries = history.get(scope) ?? [];
      entries.push(cloneValue(entry));
      history.set(scope, entries);
    },
    async listHistory(scope) {
      return (history.get(scope) ?? []).map(cloneValue);
    },
    async listHistoryScopes() {
      return [...history.keys()].sort();
    },
    async putUndo(record) {
      undoRecords.set(record.undoToken, cloneValue(record));
    },
    async getUndo(undoToken) {
      const found = undoRecords.get(undoToken);
      return found ? cloneValue(found) : null;
    },
    async getSchemaVersion() {
      return schemaVersion;
    },
    async setSchemaVersion(version) {
      schemaVersion = version;
    },
  };
}
