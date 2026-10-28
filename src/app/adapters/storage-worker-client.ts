import type { SyncRecordBackend } from '../cloud-sync-records.js';
import type { FileBackendOptions } from './file-backend.js';
import type { RuntimeZotero } from '../runtime.js';
import { joinLocalPath } from './local-path.js';
import {encodeCitationCache} from '../../modules/storage/index.js';
import type {StoredCitationGraph} from '../../contracts/storage.js';

export interface StorageWorker {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((event: { data: StorageReply }) => void) | null;
  onerror: ((event: { message?: string; preventDefault?(): void }) => void) | null;
}
export interface StorageReply { id: number; value?: unknown; error?: string; metricsRevision: number }
export type StorageWorkerFactory = () => StorageWorker;

export function nativeStorageWorkerFactory(zotero: RuntimeZotero): StorageWorkerFactory | null {
  type Host = { ChromeWorker?: new (url: string) => StorageWorker };
  const ctor = (globalThis as Host).ChromeWorker ?? (zotero.getMainWindow?.() as Host | undefined)?.ChromeWorker;
  return ctor ? () => new ctor('chrome://paper-enricher/content/storage-worker.js') : null;
}

/** 一个数据文件只由一个线程持有；RPC 始终等待提交，失败不切换第二个写入者。 */
export function createWorkerFileBackend(zotero: RuntimeZotero, options: FileBackendOptions, factory: StorageWorkerFactory): SyncRecordBackend {
  const directory = options.directory ?? (zotero.DataDirectory?.dir ? joinLocalPath(zotero.DataDirectory.dir, 'paper-enricher') : null);
  if (!directory) throw Error('无法确定后台存储目录');
  const worker = factory();
  const requests = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let sequence = 0, revision = 0, closed = false;
  let failure: Error | null = null;
  const fail = (error: Error) => {
    failure = error;
    for (const request of requests.values()) request.reject(error);
    requests.clear();
  };
  worker.onmessage = ({ data }) => {
    const request = requests.get(data.id);
    if (!request) return;
    requests.delete(data.id);
    revision = data.metricsRevision;
    if (data.error) request.reject(Error(data.error)); else request.resolve(data.value);
  };
  worker.onerror = event => { event.preventDefault?.(); fail(Error(event.message ?? '后台存储线程意外退出；未确认的数据不视为已保存')); };
  const call = <T>(method: string, args: unknown[] = []): Promise<T> => {
    if (closed || failure) return Promise.reject(failure ?? Error('后台存储已关闭'));
    const id = ++sequence;
    return new Promise<T>((resolve, reject) => {
      requests.set(id, { resolve: value => resolve(value as T), reject });
      try { worker.postMessage({ id, method, args }); }
      catch (error) { requests.delete(id); reject(error); }
    });
  };
  // init 先于所有业务请求入队；失败后后续调用全部失败，不丢弃原文件。
  const ready = call<void>('init', [{ directory, fileName: options.fileName, journal: options.journal }]);
  void ready.catch(error => fail(error instanceof Error ? error : Error(String(error))));
  const rpc = async <T>(method: string, args: unknown[] = []): Promise<T> => { await ready; return call<T>(method, args); };
  return {
    id: 'zotero-file-worker',
    get metricsRevision() { return revision; },
    getCitationSummary: key => rpc('getCitationSummary', [key]),
    appendCitationPage: (record, scope, entry) => rpc('appendCitationPage', [{...record,payload:encodeCitationCache(record.payload as StoredCitationGraph)}, scope, entry]),
    getRecord: (kind, key, options) => rpc('getRecord', [kind, key, options]),
    putRecord: record => rpc('putRecord', [record]),
    deleteRecord: (kind, key) => rpc('deleteRecord', [kind, key]),
    deleteRecords: (kind, keys) => rpc('deleteRecords', [kind, keys]),
    listRecords: (kind, options) => rpc('listRecords', [kind, options]),
    appendHistory: (scope, entry) => rpc('appendHistory', [scope, entry]),
    listHistory: scope => rpc('listHistory', [scope]),
    listHistoryScopes: () => rpc('listHistoryScopes'),
    putUndo: record => rpc('putUndo', [record]),
    getUndo: token => rpc('getUndo', [token]),
    pruneHistory: options => rpc('pruneHistory', [options]),
    getSchemaVersion: () => rpc('getSchemaVersion'),
    setSchemaVersion: version => rpc('setSchemaVersion', [version]),
    applySyncRecords: changes => rpc('applySyncRecords', [changes]),
    recordPayloadMatches: (kind, key, payload) => rpc('recordPayloadMatches', [kind, key, payload]),
    canSnapshotRecord: (kind, key, payload, limit) => rpc('canSnapshotRecord', [kind, key, payload, limit]),
    async close() {
      if (closed) return;
      try { await rpc('drain'); }
      finally { closed = true; worker.terminate(); fail(Error('后台存储已关闭')); }
    },
  };
}
