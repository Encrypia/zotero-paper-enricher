import type { AgentClientIdentity, AgentPage, AuditEvent, OperationRecord } from '../../contracts/agent.js';
import type { HistoryEntry, StorageRecordKind } from '../../contracts/storage.js';
import type { JobContext } from '../../contracts/jobs.js';
import type {
  AgentActivityStore,
  AgentClientStore,
  AgentCredentialVault,
  AgentJobRecord,
  AgentJobStore,
} from '../../agent/index.js';
import type { StorageBackend } from '../../modules/storage/index.js';
import type { CredentialStore } from './credentials.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from './prefs.js';

const AUDIT_KEY_PREFIX = 'audit:';
const OPERATION_KEY_PREFIX = 'operation:';
const AUDIT_SCOPE = 'agent:audit';
const OPERATION_SCOPE = 'agent:operations';
const CLIENT_PREF_KEY = 'agent.clients';

/** 记录种类的选择：复用 storage 已有的 `provenance` / `job`，不新建表。 */
const AUDIT_RECORD_KIND: StorageRecordKind = 'provenance';
const JOB_RECORD_KIND: StorageRecordKind = 'job';

function parseOffset(cursor: string | null): number {
  if (!cursor) return 0;
  const match = /^offset:(\d+)$/.exec(cursor.trim());
  if (!match) return 0;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function withinRange(at: string, since: string | null, until: string | null): boolean {
  const value = Date.parse(at);
  if (!Number.isFinite(value)) return false;
  if (since) {
    const lower = Date.parse(since);
    if (Number.isFinite(lower) && value < lower) return false;
  }
  if (until) {
    const upper = Date.parse(until);
    if (Number.isFinite(upper) && value > upper) return false;
  }
  return true;
}

/**
 * 审计存储：与用户界面共用同一份数据。
 *
 * - 审计事件与变更记录写成 storage 的 `provenance` 记录（同一 backend，`exportJson` 可见）；
 * - `item_changed` 额外写入条目的 history scope，UI 的 `storage.history(ref)` 能直接看到，
 *   并且带 `actor`/`clientId`/`operationId`，不会出现"Agent 另建一份审计"。
 * - 排序固定为 `at` + id 倒序，满足 13 对"稳定顺序"的要求。
 */
export function createStorageActivityStore(backend: StorageBackend): AgentActivityStore {
  const toRecord = (kind: StorageRecordKind, key: string, payload: unknown) => ({
    kind,
    key,
    schemaVersion: '1.0.0',
    updatedAt: new Date().toISOString(),
    payload,
  });

  const listAudit = async (): Promise<AuditEvent[]> => {
    const records = await backend.listRecords(AUDIT_RECORD_KIND);
    return records
      .filter((record) => record.key.startsWith(AUDIT_KEY_PREFIX))
      .map((record) => record.payload as AuditEvent)
      .filter((event): event is AuditEvent => Boolean(event) && typeof event.auditId === 'string');
  };

  const listOperations = async (): Promise<OperationRecord[]> => {
    const records = await backend.listRecords(AUDIT_RECORD_KIND);
    return records
      .filter((record) => record.key.startsWith(OPERATION_KEY_PREFIX))
      .map((record) => record.payload as OperationRecord)
      .filter((operation): operation is OperationRecord => Boolean(operation) && typeof operation.operationId === 'string');
  };

  const page = <T>(items: T[], start: number, limit: number, idOf: (item: T) => string): AgentPage<T> => {
    const sorted = items
      .slice()
      .sort((left, right) => {
        const leftAt = Date.parse((left as { at: string }).at);
        const rightAt = Date.parse((right as { at: string }).at);
        if (leftAt !== rightAt) return rightAt - leftAt;
        return idOf(right).localeCompare(idOf(left));
      })
      .slice(start, start + limit);
    return { items: sorted, nextCursor: null };
  };

  return {
    async appendEvent(event) {
      await backend.putRecord(toRecord(AUDIT_RECORD_KIND, `${AUDIT_KEY_PREFIX}${event.auditId}`, event));
      if (event.kind !== 'item_changed' || event.libraryId === null || !event.itemKey) return;
      // 与 UI 同源：同一条审计在条目的 history 里也能看到。
      const entry: HistoryEntry = {
        at: event.at,
        action: 'agent:item_changed',
        field: typeof event.details?.field === 'string' ? event.details.field : null,
        previousValue: null,
        newValue: event.summary,
        undoToken: null,
        actor: event.actor,
        clientId: event.clientId,
        requestId: event.requestId,
        operationId: event.operationId,
      };
      await backend.appendHistory(`item:${event.libraryId}/${event.itemKey}`, entry);
      await backend.appendHistory(AUDIT_SCOPE, entry);
    },

    async appendOperation(operation) {
      await backend.putRecord(
        toRecord(AUDIT_RECORD_KIND, `${OPERATION_KEY_PREFIX}${operation.operationId}`, operation),
      );
      const entry: HistoryEntry = {
        at: operation.at,
        action: 'agent:operation',
        field: operation.field,
        previousValue: operation.previousValueHash,
        newValue: operation.newValueHash,
        undoToken: operation.undoToken,
        actor: operation.actor,
        clientId: operation.clientId,
        requestId: operation.requestId,
        operationId: operation.operationId,
      };
      await backend.appendHistory(`item:${operation.item.libraryId}/${operation.item.itemKey}`, entry);
      await backend.appendHistory(OPERATION_SCOPE, entry);
    },

    async queryEvents(query) {
      const offset = parseOffset(query.cursor);
      const all = await listAudit();
      const filtered = all.filter((event) => {
        if (query.clientId && event.clientId !== query.clientId) return false;
        if (query.jobId && event.jobId !== query.jobId) return false;
        if (query.operationId && event.operationId !== query.operationId) return false;
        if (query.item) {
          if (event.libraryId !== query.item.libraryId || event.itemKey !== query.item.itemKey) return false;
        }
        if (query.kinds.length && !query.kinds.includes(event.kind)) return false;
        return withinRange(event.at, query.since, query.until);
      });
      return page(filtered, offset, Math.max(1, query.limit), (event) => event.auditId);
    },

    async queryOperations(query) {
      const offset = parseOffset(query.cursor);
      const all = await listOperations();
      const filtered = all.filter((operation) => {
        if (query.clientId && operation.clientId !== query.clientId) return false;
        if (query.jobId && operation.jobId !== query.jobId) return false;
        if (query.operationId && operation.operationId !== query.operationId) return false;
        if (query.item) {
          if (operation.item.libraryId !== query.item.libraryId || operation.item.itemKey !== query.item.itemKey) {
            return false;
          }
        }
        return withinRange(operation.at, query.since, query.until);
      });
      return page(filtered, offset, Math.max(1, query.limit), (operation) => operation.operationId);
    },
  };
}

/** 任务落盘：复用 storage 的 `job` 记录种类（append-only 覆盖写，按 jobId 键）。 */
export function createBackendAgentJobStore(backend: StorageBackend): AgentJobStore {
  const toRecord = (record: AgentJobRecord) => ({
    kind: JOB_RECORD_KIND,
    key: record.jobId,
    schemaVersion: '1.0.0',
    updatedAt: record.finishedAt ?? record.createdAt,
    payload: record,
  });

  const all = async (): Promise<AgentJobRecord[]> =>
    (await backend.listRecords(JOB_RECORD_KIND))
      .map((record) => record.payload as AgentJobRecord)
      .filter((record): record is AgentJobRecord => Boolean(record) && typeof record.jobId === 'string');

  return {
    async save(record) {
      await backend.putRecord(toRecord(record));
    },
    async get(jobId) {
      const record = await backend.getRecord(JOB_RECORD_KIND, jobId);
      return record ? (record.payload as AgentJobRecord) : null;
    },
    async findByKey(idempotencyKey) {
      const matches = (await all()).filter((record) => record.idempotencyKey === idempotencyKey);
      if (!matches.length) return null;
      // 13 要求"最近创建的一条"，幂等记录过期后新旧会共存。
      return matches.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0] ?? null;
    },
    async list() {
      return all();
    },
  };
}

/** 已配对客户端元数据（不含密钥）：只写 prefs，且从不写入 token。 */
export function createPrefsAgentClientStore(prefs: PrefAccess): AgentClientStore {
  const read = (): AgentClientIdentity[] => {
    const stored = readJsonPref<AgentClientIdentity[]>(prefs, CLIENT_PREF_KEY, []);
    return Array.isArray(stored) ? stored.filter((entry) => entry && typeof entry.clientId === 'string') : [];
  };
  const write = (entries: AgentClientIdentity[]): void => {
    writeJsonPref(prefs, CLIENT_PREF_KEY, entries);
  };

  return {
    async save(identity) {
      const entries = read().filter((entry) => entry.clientId !== identity.clientId);
      entries.push(identity);
      write(entries);
    },
    async get(clientId) {
      return read().find((entry) => entry.clientId === clientId) ?? null;
    },
    async list() {
      return read();
    },
  };
}

/** 凭据保险库：直接复用 12 的系统凭据库实现（prefs 只存引用）。 */
export function createAgentCredentialVault(store: CredentialStore): AgentCredentialVault {
  return {
    put(clientId, secret) {
      return store.store(clientId, secret);
    },
    resolve(clientId) {
      return store.resolve(clientId);
    },
    remove(clientId) {
      return store.remove(clientId);
    },
    list() {
      return store.list();
    },
  };
}

/** 仅供测试/排障：统计审计事件数量（不暴露内容）。 */
export async function countAuditEvents(backend: StorageBackend): Promise<number> {
  const records = await backend.listRecords(AUDIT_RECORD_KIND);
  return records.filter((record) => record.key.startsWith(AUDIT_KEY_PREFIX)).length;
}

/** 便于测试断言：读取某个条目的 history（与 UI 走同一入口的数据）。 */
export async function readItemHistory(backend: StorageBackend, item: { libraryId: number; itemKey: string }): Promise<HistoryEntry[]> {
  return backend.listHistory(`item:${item.libraryId}/${item.itemKey}`);
}

/** 供诊断使用：返回审计 scope 的原始条目。 */
export async function readAuditScope(backend: StorageBackend): Promise<HistoryEntry[]> {
  return backend.listHistory(AUDIT_SCOPE);
}

/** 供测试使用：`JobContext` 不参与存储，保留签名便于将来加过滤。 */
export type ActivityQueryContext = JobContext | undefined;
