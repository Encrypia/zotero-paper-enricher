import { createInlineFileBackend, type FileBackendOptions } from '../adapters/file-backend.js';
import type { SyncRecordBackend } from '../cloud-sync-records.js';
import type { RuntimeZotero } from '../runtime.js';

interface Io {
  makeDirectory(path: string, options?: { ignoreExisting?: boolean }): Promise<void>;
  readUTF8(path: string): Promise<string>;
  writeUTF8(path: string, text: string, options?: { tmpPath: string }): Promise<number>;
  getChildren(path: string): Promise<string[]>;
  remove(path: string): Promise<void>;
}
interface WorkerScope {
  IOUtils: Io;
  onmessage: ((event: { data: { id: number; method: string; args: unknown[] } }) => void) | null;
  postMessage(message: unknown): void;
}
const scope = globalThis as unknown as WorkerScope;
let backend: SyncRecordBackend | null = null;
let queue: Promise<void> = Promise.resolve();
const allowed = new Set(['getCitationSummary','appendCitationPage','getRecord','putRecord','deleteRecord','deleteRecords','listRecords','appendHistory','listHistory','listHistoryScopes','putUndo','getUndo','pruneHistory','getSchemaVersion','setSchemaVersion','applySyncRecords','recordPayloadMatches','canSnapshotRecord']);
scope.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      let value: unknown;
      if (data.method === 'init') {
        if (backend) throw Error('后台存储已初始化');
        if (!scope.IOUtils) throw Error('当前 Zotero 不支持工作线程 IOUtils');
        const options = data.args[0] as FileBackendOptions;
        const zotero = { File: {
          createDirectoryIfMissingAsync: (path: string) => scope.IOUtils.makeDirectory(path, { ignoreExisting: true }),
          getContentsAsync: (path: string) => scope.IOUtils.readUTF8(path),
          putContentsAsync: (path: string, text: string) => scope.IOUtils.writeUTF8(path, text, { tmpPath: `${path}.tmp` }),
          getChildrenAsync: (path: string) => scope.IOUtils.getChildren(path),
          removeFileAsync: (path: string) => scope.IOUtils.remove(path),
        } } as unknown as RuntimeZotero;
        backend = createInlineFileBackend(zotero, { ...options, journal: options.journal ?? true, workerFactory: false });
      } else {
        if (!backend) throw Error('后台存储尚未初始化');
        if (data.method === 'drain') await backend.close?.();
        else {
          if (!allowed.has(data.method)) throw Error('不支持的后台存储操作');
          const fn = (backend as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[data.method];
          if (!fn) throw Error('后台存储操作不可用');
          value = await fn(...data.args);
        }
      }
      scope.postMessage({ id: data.id, value, metricsRevision: backend?.metricsRevision ?? 0 });
    } catch (error) {
      scope.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error), metricsRevision: backend?.metricsRevision ?? 0 });
    }
  });
};
