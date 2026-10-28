import type { HistoryEntry, StorageRecordKind } from '../../contracts/storage.js';
import type { StoredRecordEnvelope, UndoRecord } from '../../modules/storage/index.js';
import type { RuntimeZotero } from '../runtime.js';
import { joinLocalPath } from './local-path.js';
import type { SyncRecordBackend, RecordChange } from '../cloud-sync-records.js';
import { createWorkerFileBackend, nativeStorageWorkerFactory, type StorageWorkerFactory } from './storage-worker-client.js';
import type { StoredCitationGraph, StoredCitationSummary } from '../../contracts/storage.js';
import {encodeCitationCache,decodeCitationCache,isDoiCitationCache,citationCacheSummary,type DoiCitationCache} from '../../modules/storage/index.js';

export interface FileBackendOptions {
  /** 后台使用事务日志，避免每页引文重写整库；正常关闭时合并快照。 */
  journal?: boolean;
  /** undefined 使用原生线程，false 仅用于线程内部及不具备 Worker 的测试环境。 */
  workerFactory?: StorageWorkerFactory | false;
  /** 插件数据目录；缺省 `<Zotero.DataDirectory.dir>/paper-enricher`。 */
  directory?: string;
  /** 文件名；缺省 `store.json`。 */
  fileName?: string;
}

interface BackendDocument {
  journalRevision?: number;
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
    document.journalRevision = typeof parsed.journalRevision === 'number' ? parsed.journalRevision : 0;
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
  const factory = options.workerFactory === false ? null : options.workerFactory ?? nativeStorageWorkerFactory(zotero);
  if (factory) return createWorkerFileBackend(zotero, options, factory);
  return createInlineFileBackend(zotero, options);
}

/** 工作线程复用相同事务实现；不访问 Zotero 条目或凭据。 */
export function createInlineFileBackend(zotero: RuntimeZotero, options: FileBackendOptions = {}): SyncRecordBackend {
  const file = zotero.File as RuntimeZotero['File'] & { getChildrenAsync?(path: string): Promise<string[]>; removeFileAsync?(path: string): Promise<void> };
  const dataDir = zotero.DataDirectory?.dir;
  const directory = options.directory ?? (dataDir ? joinPath(dataDir, 'paper-enricher') : null);
  if (!directory) throw new Error('无法确定插件数据目录（Zotero.DataDirectory.dir 不可用）');
  const fileName = options.fileName ?? 'store.json';
  const path = joinPath(directory, fileName);
  const backupPath = `${path}.bak`;
  const journalDirectory = `${path}.journal`;
  const journaling = options.journal === true;
  let snapshotRevision = 0;

  let document: BackendDocument | null = null;
  let lastSerialized: string | null = null;
  let pending: Promise<void> = Promise.resolve();
  let metricsRevision = 0;
  const legacyGraph = (value:unknown):value is StoredCitationGraph => !!value&&typeof value==='object'&&!!(value as StoredCitationGraph).identity&&Array.isArray((value as StoredCitationGraph).edges)&&Array.isArray((value as StoredCitationGraph).counts)&&Array.isArray((value as StoredCitationGraph).coverage);
  const packRecord = (record:StoredRecordEnvelope):StoredRecordEnvelope => record.kind==='citations'&&(isDoiCitationCache(record.payload)||legacyGraph(record.payload)) ? {...record,payload:encodeCitationCache(record.payload as StoredCitationGraph)} : record;
  const unpackRecord = (record:StoredRecordEnvelope):StoredRecordEnvelope => record.kind==='citations'&&isDoiCitationCache(record.payload) ? {...record,payload:decodeCitationCache(record.payload)} : record;
  const summary = (graph: StoredCitationGraph|DoiCitationCache):StoredCitationSummary => citationCacheSummary(encodeCitationCache(graph));
  interface PageOperation { record: StoredRecordEnvelope; scope: string; entry: HistoryEntry }
  interface JournalEntry { revision: number; page?: PageOperation; records?: Record<string, StoredRecordEnvelope | null>; history?: Record<string, HistoryEntry[] | null>; undo?: Record<string, UndoRecord | null>; schemaVersion?: string | null }
  const applyPage = (current: BackendDocument, operation: PageOperation): StoredCitationSummary => {
    const {record, scope, entry} = operation;
    const mapKey = recordKeyOf('citations', record.key);
    const previous = current.records[mapKey]?.payload;
    const old = previous ? encodeCitationCache(previous as StoredCitationGraph) : null;
    const page = clone(encodeCitationCache(record.payload as StoredCitationGraph));
    let doiList = page.doiList;
    let unknown = [...new Set([...(old?.unpositionedDois ?? []),...(page.unpositionedDois ?? [])])];
    if (page.direction === 'citations') doiList=[...new Set([...(old?.doiList ?? []),...page.doiList])];
    else {
      doiList=[...(old?.doiList ?? [])];
      while(doiList.length<page.doiList.length)doiList.push(null);
      page.doiList.forEach((doi,index)=>{if(doi&&!doiList[index])doiList[index]=doi;else if(doi&&doiList[index]!==doi){unknown.push(doiList[index]!,doi);doiList[index]=null;}});
      const positioned=new Set(doiList.filter(Boolean));unknown=[...new Set(unknown)].filter(doi=>!positioned.has(doi));
    }
    const coverage = new Map((old?.coverage ?? []).map(value => [value.provider, value]));
    for (const value of page.coverage) coverage.set(value.provider, value);
    const counts = new Map((old?.counts ?? []).map(value => [value.provider, value]));
    for (const value of page.counts) if (value.count !== null || !counts.has(value.provider)) counts.set(value.provider, value);
    const graph:DoiCitationCache = { ...page, doiList, ...(page.direction==='references'?{unpositionedDois:unknown,referenceOrderConfirmed:unknown.length===0&&(page.referenceOrderConfirmed===true||old?.referenceOrderConfirmed===true)}:{}), coverage:[...coverage.values()], counts:[...counts.values()] };
    current.records[mapKey] = {...record, payload:graph};
    current.history[scope] = [...(current.history[scope] ?? []), clone(entry)];
    return summary(graph);
  };
  const journalFiles = async () => {
    if (!file?.getChildrenAsync) throw Error('后台事务日志目录接口不可用');
    try { return (await file.getChildrenAsync(journalDirectory)).filter(name => /[\\/]\d{12}\.json$/.test(name)).sort(); }
    catch (error) { if ((error as {name?:string;code?:string}).name === 'NotFoundError' || (error as {code?:string}).code === 'ENOENT') return []; throw error; }
  };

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
    const loaded = parsed ?? emptyDocument();
    const hadLegacyCitations=Object.values(loaded.records).some(record=>record.kind==='citations'&&legacyGraph(record.payload));
    lastSerialized = parsed ? JSON.stringify(loaded) : null;
    snapshotRevision = loaded.journalRevision ?? 0;
    if (journaling) for (const name of await journalFiles()) {
      const revision = Number(name.match(/(\d{12})\.json$/)![1]);
      if (revision <= snapshotRevision) continue;
      const operation = JSON.parse((await file!.getContentsAsync!(name))) as JournalEntry;
      if (operation.revision !== revision || revision !== (loaded.journalRevision ?? 0)+1) throw Error('事务日志不连续，保留原文件并停止写入');
      if (operation.page) applyPage(loaded, operation.page);
      else {
        for (const [key, value] of Object.entries(operation.records ?? {})) { if (value) loaded.records[key]=value; else delete loaded.records[key]; }
        for (const [key, value] of Object.entries(operation.history ?? {})) { if (value) loaded.history[key]=value; else delete loaded.history[key]; }
        for (const [key, value] of Object.entries(operation.undo ?? {})) { if (value) loaded.undo[key]=value; else delete loaded.undo[key]; }
        if ('schemaVersion' in operation) loaded.schemaVersion=operation.schemaVersion ?? null;
      }
      loaded.journalRevision = revision;
    }
    document = loaded;
    // 首次迁移一次性核对并改写当前快照、备份；旧引文书目信息不留在活动缓存。
    let migrated = hadLegacyCitations;
    for(const [key,record] of Object.entries(loaded.records)) {
      const packed=packRecord(record);if(packed!==record&&!isDoiCitationCache(record.payload)){loaded.records[key]=packed;migrated=true;}
    }
    for(const [key,undo] of Object.entries(loaded.undo))if(undo.recordKind==='citations'){delete loaded.undo[key];migrated=true;}
    if(migrated){
      const text=JSON.stringify(loaded);
      if(!file?.putContentsAsync)throw Error('引文缓存迁移写入不可用');
      try{
        await file.putContentsAsync(backupPath,text);await file.putContentsAsync(path,text);
        lastSerialized=text;snapshotRevision=loaded.journalRevision??0;
        if(journaling&&file.removeFileAsync)for(const name of await journalFiles())if(Number(name.match(/(\d{12})\.json$/)![1])<=snapshotRevision)await file.removeFileAsync(name);
      }catch(error){document=null;throw error;}
    }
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

  let compacting: Promise<void> | null = null;
  const compact = async (snapshot: BackendDocument | null = document): Promise<void> => {
    if (!snapshot || (snapshot.journalRevision ?? 0) <= snapshotRevision) return;
    const previousRevision = snapshotRevision;
    await flush(snapshot);
    snapshotRevision = snapshot.journalRevision ?? 0;
    // 保留上一份快照以后的日志，主文件损坏时仍能从备份完整重放。
    if (file?.removeFileAsync) for (const name of await journalFiles()) {
      if (Number(name.match(/(\d{12})\.json$/)![1]) <= previousRevision) await file.removeFileAsync(name);
    }
  };
  const mutate = async (change: (document: BackendDocument) => void, affectsMetrics = false, page?: PageOperation): Promise<void> => {
    const operation = pending.then(async () => {
      // 事务只替换记录及顶层映射，不修改已发布的记录对象。
      // 避免每次保存一个摘要/审计都同步序列化、解析整份引文库。
      const current = await load();
      const snapshot: BackendDocument = { ...current, records: { ...current.records }, history: { ...current.history }, undo: { ...current.undo } };
      change(snapshot);
      if (journaling) {
        const revision = (current.journalRevision ?? 0)+1;
        const changes = <T>(before:Record<string,T>, after:Record<string,T>):Record<string,T|null> => Object.fromEntries([...new Set([...Object.keys(before),...Object.keys(after)])].filter(key=>before[key]!==after[key]).map(key=>[key,after[key] ?? null]));
        const operation: JournalEntry = page ? {revision,page:{...page,record:packRecord(page.record)}} : {revision,records:changes(current.records,snapshot.records),history:changes(current.history,snapshot.history),undo:changes(current.undo,snapshot.undo),schemaVersion:snapshot.schemaVersion};
        await file?.createDirectoryIfMissingAsync?.(journalDirectory);
        if (!file?.putContentsAsync) throw Error('事务日志写入接口不可用');
        await file.putContentsAsync(joinPath(journalDirectory,`${String(revision).padStart(12,'0')}.json`),JSON.stringify(operation));
        snapshot.journalRevision = revision;
      } else await flush(snapshot);
      // 落盘成功后才发布内存状态，失败的审计不能表现为已经记录。
      document = snapshot;
      if (affectsMetrics) metricsRevision++;
      if (journaling && !compacting && (snapshot.journalRevision ?? 0)-snapshotRevision >= 64) {
        // 日志已持久化，快照合并的慢磁盘 I/O 不阻塞后续小写入或停止确认。
        compacting = compact(snapshot).catch(error=>zotero.logError?.(error)).finally(()=>{compacting=null;});
      }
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
    async getCitationSummary(key) {
      const stored = (await load()).records[recordKeyOf('citations', key)];
      return stored ? clone(summary(stored.payload as StoredCitationGraph)) : null;
    },
    async appendCitationPage(record, scope, entry) {
      let result: StoredCitationSummary | null = null;
      await mutate(current => { result = applyPage(current,{record,scope,entry}); }, false, {record,scope,entry});
      return clone(result!);
    },
    async recordPayloadMatches(kind, key, payload) {
      const stored = (await load()).records[recordKeyOf(kind, key)];
      const candidate=kind==='citations'?encodeCitationCache(payload as StoredCitationGraph):payload;
      return Boolean(stored && JSON.stringify(stored.payload) === JSON.stringify(candidate));
    },
    async canSnapshotRecord(kind, key, payload, limit) {
      if(kind==='citations')return false;
      const previous = (await load()).records[recordKeyOf(kind, key)];
      return (JSON.stringify(payload)?.length ?? 0) <= limit && (!previous || (JSON.stringify(previous.payload)?.length ?? 0) <= limit);
    },
    async close() { await pending; await compacting; if (journaling) await compact(); },

    async getRecord(kind, key, options) {
      const current = await load();
      const found = current.records[recordKeyOf(kind, key)];
      return found ? clone(options?.compactCitations ? found : unpackRecord(found)) : null;
    },

    async putRecord(record) {
      await mutate((current) => {
        current.records[recordKeyOf(record.kind, record.key)] = clone(packRecord(record));
      }, record.kind === 'metrics');
    },
    async applySyncRecords(changes: RecordChange[]) {
      if (!changes.length) return;
      await mutate(current => {
        for (const change of changes) {
          if (JSON.stringify(current.records[recordKeyOf(change.kind, change.key)] ?? null) !== JSON.stringify(change.expected ? packRecord(change.expected):null)) throw new Error('同步提交前记录已改变，保留本机数据');
        }
        for (const change of changes) {
          const key = recordKeyOf(change.kind, change.key);
          if (change.value) current.records[key] = clone(packRecord(change.value)); else delete current.records[key];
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

    async listRecords(kind, options) {
      const current = await load();
      return Object.values(current.records)
        .filter((record) => (!kind ? true : record.kind === kind))
        .slice()
        .sort((left, right) => left.kind.localeCompare(right.kind) || left.key.localeCompare(right.key))
        .map(record=>clone(options?.compactCitations ? record : unpackRecord(record)));
    },

    async appendHistory(scope, entry) {
      await mutate((current) => {
        current.history[scope] = [...(current.history[scope] ?? []), clone(entry)];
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
