/** 记录级与存储级迁移。迁移只改插件自己的记录，不动 Zotero 数据库。 */

import type { StorageRecordKind } from '../../contracts/storage.js';
import {
  LEGACY_SCHEMA_VERSION,
  RECORD_SCHEMA_VERSION,
  STORAGE_SCHEMA_VERSION,
  type StorageBackend,
  type StoredRecordEnvelope,
} from './backend.js';

export interface RecordMigration {
  id: string;
  fromVersion: string;
  toVersion: string;
  migrate(kind: StorageRecordKind, payload: unknown): unknown;
}

export interface RecordUpgradeResult {
  payload: unknown;
  applied: string[];
}

function toParts(version: string): number[] {
  return version
    .split('.')
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0));
}

export function compareVersions(left: string, right: string): number {
  const leftParts = toParts(left);
  const rightParts = toParts(right);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParts[index] ?? 0;
    const rightPart = rightParts[index] ?? 0;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

/** 0.9.0 的摘要是纯字符串或 `{abstract}`，升级为 StoredAbstract。 */
export const RECORD_MIGRATIONS: readonly RecordMigration[] = [
  {
    id: 'record-0.9.0-to-1.0.0',
    fromVersion: LEGACY_SCHEMA_VERSION,
    toVersion: RECORD_SCHEMA_VERSION,
    migrate(kind, payload) {
      if (kind === 'abstract') {
        if (typeof payload === 'string') {
          return { text: payload.trim() ? payload : null, provenance: null, schemaVersion: RECORD_SCHEMA_VERSION };
        }
        if (payload && typeof payload === 'object') {
          const record = payload as Record<string, unknown>;
          if (typeof record.text !== 'string' && typeof record.abstract === 'string') {
            return {
              text: record.abstract,
              provenance: record.provenance ?? null,
              schemaVersion: RECORD_SCHEMA_VERSION,
            };
          }
          return { ...record, schemaVersion: RECORD_SCHEMA_VERSION };
        }
      }
      return payload;
    },
  },
];

export function upgradeRecordPayload(
  kind: StorageRecordKind,
  payload: unknown,
  fromVersion: string,
  target: string = RECORD_SCHEMA_VERSION,
): RecordUpgradeResult {
  let current = fromVersion;
  let value = payload;
  const applied: string[] = [];
  for (let guard = 0; guard < 10 && compareVersions(current, target) < 0; guard += 1) {
    const migration = RECORD_MIGRATIONS.find((candidate) => candidate.fromVersion === current);
    if (!migration) break;
    value = migration.migrate(kind, value);
    applied.push(migration.id);
    current = migration.toVersion;
  }
  return { payload: value, applied };
}

export interface StorageMigration {
  id: string;
  fromVersion: string;
  toVersion: string;
  apply(backend: StorageBackend): Promise<void>;
}

/** 存储级迁移：逐条升级记录版本号；不删除任何历史。 */
export function createStorageMigrations(): StorageMigration[] {
  return [
    {
      id: 'storage-0.9.0-to-1.0.0',
      fromVersion: LEGACY_SCHEMA_VERSION,
      toVersion: STORAGE_SCHEMA_VERSION,
      async apply(backend) {
        const records = await backend.listRecords();
        for (const record of records) {
          const upgrade = upgradeRecordPayload(record.kind, record.payload, record.schemaVersion);
          if (!upgrade.applied.length) continue;
          const next: StoredRecordEnvelope = {
            ...record,
            schemaVersion: RECORD_SCHEMA_VERSION,
            payload: upgrade.payload,
          };
          await backend.putRecord(next);
        }
      },
    },
  ];
}
