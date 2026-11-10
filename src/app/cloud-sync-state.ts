import type { RuntimeZotero } from './runtime.js';
import { joinLocalPath } from './adapters/local-path.js';
export interface CloudSyncState { read(key: string): Promise<unknown>; write(key: string, value: unknown): Promise<void> }
export function createCloudSyncState(zotero: RuntimeZotero): CloudSyncState {
  const directory = joinLocalPath(zotero.DataDirectory!.dir, 'paper-enricher');
  return {
    async read(key) {
      if (!['checkpoint','backup','carry','prune'].includes(key)) throw new Error('非法同步状态名');
      try { return JSON.parse(await zotero.File!.getContentsAsync!(joinLocalPath(directory, `cloud-sync-v2-${key}.json`))); }
      catch (error) {
        const file = zotero.File?.pathToFile?.(joinLocalPath(directory, `cloud-sync-v2-${key}.json`)) as { exists?(): boolean } | undefined;
        if (file?.exists && !file.exists()) return null;
        const missing = error as { name?: string; message?: string; becauseNoSuchFile?: boolean };
        if (missing.becauseNoSuchFile || /NotFoundError|NS_ERROR_FILE_NOT_FOUND/.test(missing.name ?? '') || /ENOENT|no such file|not found|文件不存在/i.test(missing.message ?? '')) return null;
        throw new Error('本机云同步状态无法读取，已停止同步');
      }
    },
    async write(key, value) {
      if (!['checkpoint','backup','carry','prune'].includes(key)) throw new Error('非法同步状态名');
      await zotero.File!.createDirectoryIfMissingAsync?.(directory);
      await zotero.File!.putContentsAsync!(joinLocalPath(directory, `cloud-sync-v2-${key}.json`), JSON.stringify(value));
    },
  };
}
