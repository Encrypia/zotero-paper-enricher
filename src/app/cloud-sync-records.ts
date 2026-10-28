import type { StorageBackend, StoredRecordEnvelope } from '../modules/storage/index.js';
import type { RuntimeZotero } from './runtime.js';
import type { CloudSyncState } from './cloud-sync-state.js';
import type { SyncLocalData } from './cloud-sync.js';
import { validateSnapshot, stable, mergeExpandedSync, type SyncSnapshot } from './cloud-sync-model.js';
import { cleanRecordTree, object, recordSnapshotKey, SYNC_RECORD_KINDS, validateCloudRecord } from './cloud-record-model.js';

export interface RecordChange { kind: StoredRecordEnvelope['kind']; key: string; expected: StoredRecordEnvelope | null; value: StoredRecordEnvelope | null }
export interface SyncRecordBackend extends StorageBackend { applySyncRecords?(changes: RecordChange[]): Promise<void> }
export interface LibraryMapping { toCloud(id: number): string | null; toLocal(id: string): number | null }
interface LibraryRuntime { Users?: { getCurrentUserID(): number | null }; Groups?: { getAll(): Array<{ libraryID: number; groupID: number }> } }
export function createSyncLibraryMapping(zotero: RuntimeZotero): LibraryMapping {
  const runtime = zotero as RuntimeZotero & LibraryRuntime;
  return {
    toCloud(id) {
      const user = runtime.Users?.getCurrentUserID();
      if (id === zotero.Libraries?.userLibraryID) return user ? `user:${user}` : null;
      const group = runtime.Groups?.getAll().find(group => group.libraryID === id);
      return group ? `group:${group.groupID}` : null;
    },
    toLocal(id) {
      const user = runtime.Users?.getCurrentUserID();
      if (user && id === `user:${user}`) return zotero.Libraries?.userLibraryID ?? null;
      return runtime.Groups?.getAll().find(group => id === `group:${group.groupID}`)?.libraryID ?? null;
    },
  };
}
function mapRefs(value: unknown, library: (id: unknown) => unknown): unknown {
  if (Array.isArray(value)) return value.map(entry => mapRefs(entry, library));
  if (!object(value)) return value;
  const out = Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, mapRefs(entry, library)]));
  if ('libraryId' in value) { const id = library(value.libraryId); if (id === null) throw new Error('文库身份尚不可用'); out.libraryId = id; }
  return out;
}
function localKey(record: StoredRecordEnvelope, mapping: LibraryMapping): string | null {
  if (!['ai_note','keyword_index'].includes(record.kind)) return record.key;
  const match = /^((?:user|group):[1-9]\d*)\/([A-Za-z0-9]{1,32})$/.exec(record.key);
  if (!match) throw new Error('同步条目键无效');
  const library = mapping.toLocal(match[1]!); return library === null ? null : `${library}/${match[2]}`;
}
export function createCloudRecordData(options: { backend: SyncRecordBackend; mapping: LibraryMapping; state: CloudSyncState; now(): string }): SyncLocalData {
  const { backend, mapping, state } = options;
  const toCloud = (record: StoredRecordEnvelope) => validateCloudRecord({ ...record, payload: mapRefs(cleanRecordTree(record.payload), id => typeof id === 'number' ? mapping.toCloud(id) : null) });
  const toLocal = (input: unknown) => {
    const record = validateCloudRecord(input), key = localKey(record, mapping);
    if (!key) return null;
    try { return { ...record, key, payload: mapRefs(record.payload, id => typeof id === 'string' ? mapping.toLocal(id) : null) }; }
    catch { return null; }
  };
  const capture = async (): Promise<SyncSnapshot> => {
    const carried = validateSnapshot(await state.read('carry') ?? {});
    const data: SyncSnapshot = {};
    let changedCarry = false;
    const resolved: RecordChange[] = [];
    for (const [key, value] of Object.entries(carried)) {
      if (key.startsWith('record:')) {
        const record = toLocal(value);
        if (record) {
          const current = await backend.getRecord(record.kind, record.key);
          const merged = current ? mergeExpandedSync({}, { [key]: toCloud({ ...current, key: (value as StoredRecordEnvelope).key }) }, { [key]: value }).data : { [key]: value };
          for (const [archive, entry] of Object.entries(merged)) if (archive.startsWith('archive:')) data[archive] = entry;
          const next = toLocal(merged[key])!;
          if (stable(current) !== stable(next)) resolved.push({ kind: record.kind, key: record.key, expected: current, value: next });
          changedCarry = true; continue;
        }
      }
      data[key] = value;
    }
    if (resolved.length) {
      if (backend.applySyncRecords) await backend.applySyncRecords(resolved);
      else for (const change of resolved) await backend.putRecord(change.value!);
    }
    if (changedCarry) await state.write('carry', data);
    for (const kind of SYNC_RECORD_KINDS) for (const record of await backend.listRecords(kind,{compactCitations:true})) {
      if (kind === 'keyword_index' && record.key === 'vocabulary') continue;
      let key = record.key;
      if (['ai_note','keyword_index'].includes(kind)) {
        const match = /^(\d+)\/([A-Za-z0-9]{1,32})$/.exec(key);
        if (!match) throw new Error('本机条目索引键无效');
        const library = mapping.toCloud(Number(match[1]));
        if (!library) throw new Error('请先登录 Zotero 并同步文库身份，再同步插件数据');
        key = `${library}/${match[2]}`;
      }
      const payload = mapRefs(cleanRecordTree(record.payload), id => typeof id === 'number' ? mapping.toCloud(id) : null);
      const safe = validateCloudRecord({ ...record, key, payload });
      data[recordSnapshotKey(kind, key)] = safe;
    }
    return validateSnapshot(data);
  };
  return {
    capture,
    async apply(input, expected) {
      const data = validateSnapshot(input);
      if (stable(await capture()) !== stable(expected)) throw new Error('同步期间插件数据已改变，保留本机修改并稍后重试');
      const changes: RecordChange[] = [], carry: SyncSnapshot = {};
      for (const key of new Set([...Object.keys(expected), ...Object.keys(data)])) {
        if (key.startsWith('archive:')) { if (data[key]) carry[key] = data[key]; continue; }
        if (!key.startsWith('record:')) continue;
        const incoming = data[key], previous = expected[key];
        if (incoming && !toLocal(incoming)) { carry[key] = incoming; continue; }
        if (stable(incoming) === stable(previous)) continue;
        const record = toLocal(incoming ?? previous); if (!record) continue;
        const current = await backend.getRecord(record.kind, record.key,{compactCitations:true});
        // Recheck the sanitized cloud form without permitting changes queued after capture to be overwritten.
        const expectedRecord = previous ? toLocal(previous) : null;
        if (Boolean(current) !== Boolean(expectedRecord) || current && expectedRecord && (current.updatedAt !== expectedRecord.updatedAt || stable(cleanRecordTree(current.payload)) !== stable(expectedRecord.payload))) throw new Error('本机记录已改变，保留修改并稍后重试');
        changes.push({ kind: record.kind, key: record.key, expected: current, value: incoming ? record : null });
      }
      if (changes.length) {
        if (backend.applySyncRecords) await backend.applySyncRecords(changes);
        else for (const change of changes) {
          if (stable(await backend.getRecord(change.kind, change.key,{compactCitations:true})) !== stable(change.expected)) throw new Error('本机记录已改变，稍后重试');
          if (change.value) await backend.putRecord(change.value); else await backend.deleteRecord(change.kind, change.key);
        }
      }
      await state.write('carry', carry);
    },
  };
}
export function combineSyncData(settings: SyncLocalData, records: SyncLocalData): SyncLocalData {
  const isRecord = (key: string) => key.startsWith('record:') || key.startsWith('archive:');
  const part = (data: SyncSnapshot, records: boolean) => Object.fromEntries(Object.entries(data).filter(([key]) => isRecord(key) === records));
  const capture = async () => ({ ...await settings.capture(), ...await records.capture() });
  return { capture, async apply(data, expected) {
    if (stable(await capture()) !== stable(expected)) throw new Error('本机数据已改变，稍后重试');
    if (stable(part(data, true)) !== stable(part(expected, true))) await records.apply(part(data, true), part(expected, true));
    if (stable(part(data, false)) !== stable(part(expected, false))) await settings.apply(part(data, false), part(expected, false));
  } };
}
