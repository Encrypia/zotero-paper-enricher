import type { HistoryEntry, StorageRecordKind } from '../../contracts/storage.js';
import type { StoredRecordEnvelope, UndoRecord } from '../../modules/storage/index.js';
import type { RuntimeZotero } from '../runtime.js';
import { joinLocalPath } from './local-path.js';
import type { SyncRecordBackend, RecordChange } from '../cloud-sync-records.js';

export interface FileBackendOptions {
  /** 插件数据目录；缺省 `<Zotero.DataDirectory.dir>/paper-enricher`。 */
  directory?: string;
  /** 文件名；缺省 `store.json`。 */
  fileName?: string;
}

interface BackendDocument {
  schemaVersion: string | null;
  records: Record<string, StoredRecordEnvelope>;
  history: Record<string, HistoryEntry[]>;
  undo: Record<string, UndoRecord>;
}

function emptyDocument(): BackendDocument {
  return { schemaVersion: null, records: {}, history: {}, undo: {} };
}

function recordKeyOf(kind: StorageRecordKind, key: string): string {
  return `${kind}\u0000${key}`;
}

function clone<T>(value: T): T {
  // 本后端只接受 JSON 持久化数据；Zotero bootstrap 沙箱可能没有 structuredClone。
  return JSON.parse(JSON.stringify(value)) as T;
}

function joinPath(directory: string, name: string): string {
  return joinLocalPath(directory, name);
}

/** 宽容解析：结构不对时按空库处理，绝不因为坏文件阻塞启动。 */
function parseDocument(text: string): BackendDocument | null {
  try {
    const parsed = JSON.parse(text) as Partial<BackendDocument> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const document = emptyDocument();
    document.schemaVersion = typeof parsed.schemaVersion === 'string' ? parsed.schemaVersion : null;
    if (parsed.records && typeof parsed.records === 'object') {
      for (const [key, value] of Object.entries(parsed.records)) {
        if (value && typeof value === 'object') document.records[key] = value as StoredRecordEnvelope;
      }
    }
    if (parsed.history && typeof parsed.history === 'object') {
      for (const [scope, entries] of Object.entries(parsed.history)) {
        if (Array.isArray(entries)) document.history[scope] = entries as HistoryEntry[];
      }
    }
    if (parsed.undo && typeof parsed.undo === 'object') {
      for (const [token, record] of Object.entries(parsed.undo)) {
        if (record && typeof record === 'object') document.undo[token] = record as UndoRecord;
      }
    }
    return document;
  } catch {
    return null;
  }
}

/**
 * 落盘 `StorageBackend`。
 *
 * - 位置：`<DataDirectory>/paper-enricher/store.json`，与 Zotero 数据库完全分离，
 *   不建表、不写 Zotero 表，因此不随 Zotero 同步；
 * - 写入串行化（同一时刻只有一个 `putContentsAsync`），避免交错写坏文件；
 * - 每次写入前保留上一份为 `store.json.bak`，主文件解析失败时回退；
 * - 历史与撤销记录 append-only，不物理删除（撤销只标记 `consumedAt`）。
 */
export function createZoteroFileBackend(
  zotero: RuntimeZotero,
  options: FileBackendOptions = {},
): SyncRecordBackend {
  const file = zotero.File;
  const dataDir = zotero.DataDirectory?.dir;
  const directory = options.directory ?? (dataDir ? joinPath(dataDir, 'paper-enricher') : null);
  if (!directory) throw new Error('无法确定插件数据目录（Zotero.DataDirectory.dir 不可用）');
  const fileName = options.fileName ?? 'store.json';
  const path = joinPath(directory, fileName);
  const backupPath = `${path}.bak`;

  let document: BackendDocument | null = null;
  let lastSerialized: string | null = null;
  let pending: Promise<void> = Promise.resolve();
  let metricsRevision = 0;

  const ensureDirectory = async (): Promise<void> => {
    await file?.createDirectoryIfMissingAsync?.(directory);
  };

  const load = async (): Promise<BackendDocument> => {
    if (document) return document;
    await ensureDirectory();
    let text: string | null = null;
    try {
      text = (await file?.getContentsAsync?.(path)) ?? null;
    } catch {
      text = null;
    }
    let parsed = text ? parseDocument(text) : null;
    if (!parsed) {
      try {
        const backup = (await file?.getContentsAsync?.(backupPath)) ?? null;
        parsed = backup ? parseDocument(backup) : null;
      } catch {
        parsed = null;
      }
    }
    document = parsed ?? emptyDocument();
    lastSerialized = parsed ? JSON.stringify(document) : null;
    return document;
  };

  const flush = async (snapshot: BackendDocument): Promise<void> => {
    if (!file?.putContentsAsync) throw new Error('Zotero.File.putContentsAsync 不可用');
    const text = JSON.stringify(snapshot);
    if (text === lastSerialized) return;
    await ensureDirectory();
    if (lastSerialized !== null) await file.putContentsAsync(backupPath, lastSerialized);
    await file.putContentsAsync(path, text);
    lastSerialized = text;
  };

  const mutate = async (change: (document: BackendDocument) => void, affectsMetrics = false): Promise<void> => {
    const operation = pending.then(async () => {
      const snapshot = clone(await load());
      change(snapshot);
      await flush(snapshot);
      // 落盘成功后才发布内存状态，失败的审计不能表现为已经记录。
      document = snapshot;
      if (affectsMetrics) metricsRevision++;
    });
    pending = operation.catch((error: unknown) => {
      zotero.logError?.(error);
    });
    // 队列可继续，但本次调用必须向上报告失败，让写入保护生效。
    await operation;
  };

  return {
    id: 'zotero-file',
    get metricsRevision() { return metricsRevision; },

    async getRecord(kind, key) {
      const current = await load();
      const found = current.records[recordKeyOf(kind, key)];
      return found ? clone(found) : null;
    },

    async putRecord(record) {
      await mutate((current) => {
        current.records[recordKeyOf(record.kind, record.key)] = clone(record);
      }, record.kind === 'metrics');
    },
    async applySyncRecords(changes: RecordChange[]) {
      if (!changes.length) return;
      await mutate(current => {
        for (const change of changes) {
          if (JSON.stringify(current.records[recordKeyOf(change.kind, change.key)] ?? null) !== JSON.stringify(change.expected)) throw new Error('同步提交前记录已改变，保留本机数据');
        }
        for (const change of changes) {
          const key = recordKeyOf(change.kind, change.key);
          if (change.value) current.records[key] = clone(change.value); else delete current.records[key];
        }
      }, changes.some(change => change.kind === 'metrics'));
    },

    async deleteRecord(kind, key) {
      const current = await load();
      const mapKey = recordKeyOf(kind, key);
      if (!(mapKey in current.records)) return false;
      await mutate((next) => {
        delete next.records[mapKey];
      }, kind === 'metrics');
      return true;
    },

    /**
     * 批量删除：一次 clone + 一次落盘。
     *
     * 逐条删的代价是每条都重写整份 store（含备份），几百个期刊就是几百次全量写；
     * 一键清除必须走这里。
     */
    async deleteRecords(kind, keys) {
      const current = await load();
      const present = keys.filter((key) => recordKeyOf(kind, key) in current.records);
      if (!present.length) return 0;
      await mutate((next) => {
        for (const key of present) delete next.records[recordKeyOf(kind, key)];
      }, kind === 'metrics');
      return present.length;
    },

    /** 只清理撤销快照与审计日志，业务记录（含引文关系）一律不动。 */
    async pruneHistory(options) {
      const current = await load();
      const expiredUndo = Object.keys(current.undo).filter((token) => (current.undo[token]?.createdAt ?? '') < options.undoBefore);
      let expiredHistory = 0;
      for (const entries of Object.values(current.history)) {
        expiredHistory += entries.filter((entry) => entry.at < options.historyBefore).length;
      }
      if (!expiredUndo.length && !expiredHistory) return { undo: 0, history: 0 };
      await mutate((next) => {
        for (const token of expiredUndo) delete next.undo[token];
        for (const [scope, entries] of Object.entries(next.history)) {
          const kept = entries.filter((entry) => entry.at >= options.historyBefore);
          if (kept.length) next.history[scope] = kept;
          else delete next.history[scope];
        }
      });
      return { undo: expiredUndo.length, history: expiredHistory };
    },

    async listRecords(kind) {
      const current = await load();
      return Object.values(current.records)
        .filter((record) => (!kind ? true : record.kind === kind))
        .slice()
        .sort((left, right) => left.kind.localeCompare(right.kind) || left.key.localeCompare(right.key))
        .map(clone);
    },

    async appendHistory(scope, entry) {
      await mutate((current) => {
        const entries = current.history[scope] ?? [];
        entries.push(clone(entry));
        current.history[scope] = entries;
      });
    },

    async listHistory(scope) {
      const current = await load();
      return (current.history[scope] ?? []).map(clone);
    },

    async listHistoryScopes() {
      const current = await load();
      return Object.keys(current.history).sort();
    },

    async putUndo(record) {
      await mutate((current) => {
        current.undo[record.undoToken] = clone(record);
      });
    },

    async getUndo(undoToken) {
      const current = await load();
      const found = current.undo[undoToken];
      return found ? clone(found) : null;
    },

    async getSchemaVersion() {
      const current = await load();
      return current.schemaVersion;
    },

    async setSchemaVersion(version) {
      await mutate((current) => {
        current.schemaVersion = version;
      });
    },
  };
}
