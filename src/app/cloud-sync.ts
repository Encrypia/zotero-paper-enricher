import type { PrefAccess } from './adapters/prefs.js';
import { readJsonPref, writeJsonPref } from './adapters/prefs.js';
import { checkCloudStatus, strongEtag, verifyConditionalWrites, type CloudTransport } from './adapters/cloud-webdav.js';
import { encodeSyncDocument, mergeSync, mergeExpandedSync, parseSyncDocument, stable, validateSnapshot, type SyncSnapshot } from './cloud-sync-model.js';
import type { CloudSyncState } from './cloud-sync-state.js';

export interface SyncLocalData {
  capture(): Promise<SyncSnapshot>;
  /** Must reject if local content no longer equals expected. */
  apply(data: SyncSnapshot, expected: SyncSnapshot): Promise<void>;
}
export interface SyncStatus { kind: 'idle' | 'syncing' | 'ok' | 'error' | 'conflict' | 'empty' | 'disabled'; message: string; conflicts: string[]; lastSuccess: string | null; revision: number }
interface Checkpoint { identity: string; base: SyncSnapshot }
export interface CloudSyncOptions {
  prefs: PrefAccess;
  local: SyncLocalData;
  connect(): Promise<CloudTransport>;
  now?: () => string;
  expanded?: boolean;
  state?: CloudSyncState;
}
export function createCloudSync(options: CloudSyncOptions) {
  const { prefs, local } = options;
  const name = options.expanded ? 'data-v2.json' : 'settings-v1.json';
  const readState = async (key: string) => options.state ? options.state.read(key) : readJsonPref(prefs, `cloudSync.${key}`, null);
  const writeState = async (key: string, value: unknown) => { if (options.state) await options.state.write(key, value); else writeJsonPref(prefs, `cloudSync.${key}`, value); };
  let status: SyncStatus = { kind: 'idle', message: '尚未同步', conflicts: [], lastSuccess: null, revision: 0 };
  const listeners = new Set<(status: SyncStatus) => void>();
  let running: Promise<SyncStatus> | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let verifiedIdentity: string | null = null;
  const enabled = () => prefs.get('cloudSync.enabled') !== false;
  const publish = (kind: SyncStatus['kind'], message: string, conflicts: string[] = []) => {
    status = { ...status, kind, message, conflicts };
    for (const listener of [...listeners]) { try { listener({ ...status, conflicts: [...conflicts] }); } catch { /* observers cannot abort syncing */ } }
    return status;
  };
  const assertActive = () => { if (stopped || !enabled()) throw new Error('同步已停止'); };
  const assertUnchanged = async (snapshot: SyncSnapshot) => {
    assertActive();
    if (stable(await local.capture()) !== stable(snapshot)) throw new Error('同步期间本机设置或词库已改变，已保留本机修改，请重新同步');
  };
  async function perform(initialize: boolean, choice?: 'local' | 'remote'): Promise<SyncStatus> {
    if (!enabled()) return publish('disabled', '自动同步已关闭');
    publish('syncing', '正在读取云端设置和词库…');
    try {
      assertActive();
      const transport = await options.connect();
      const initial = validateSnapshot(await local.capture());
      const saved = await readState('checkpoint') as Checkpoint | null;
      const base = saved?.identity === transport.identity ? validateSnapshot(saved.base) : null;
      // Some WebDAV servers return 409 for a file whose parent collection does not exist.
      // Only an explicit first-upload action may create that plugin-specific collection.
      if (initialize && !options.expanded) { const made = await transport.request('MKCOL', ''); checkCloudStatus(made.status, [201, 405], made.body); }
      let response = await transport.request('GET', name);
      if (options.expanded && initialize && response.status === 409) {
        { const made = await transport.request('MKCOL', ''); checkCloudStatus(made.status, [201, 405], made.body); }
        response = await transport.request('GET', name);
      }
      assertActive();
      checkCloudStatus(response.status, [200, 404], response.body);
      if (response.status === 404 && base) throw new Error('原有云端同步文件已丢失，已停止上传；请恢复网盘文件后重试');
      if (response.status === 404 && !initialize) return publish('empty', '云端尚无插件数据；请在保存好设置的电脑上点击“立即同步 / 首次上传”');
      const remote = response.status === 200 ? parseSyncDocument(response.body) : null;
      let legacy: SyncSnapshot | null = null;
      if (options.expanded && !remote) {
        const previous = await transport.request('GET', 'settings-v1.json');
        checkCloudStatus(previous.status, [200, 404]);
        if (previous.status === 200) legacy = parseSyncDocument(previous.body);
      }
      // New installations restore the complete remote scope. Local defaults never enter the upload path.
      const localRecords = Object.fromEntries(Object.entries(initial).filter(([key]) => key.startsWith('record:') || key.startsWith('archive:')));
      const merged = options.expanded
        ? remote ? mergeExpandedSync(base ?? {}, base ? initial : localRecords, remote)
          : { data: legacy ? { ...legacy, ...localRecords } : initial, conflicts: [] }
        : remote && base ? mergeSync(base, initial, remote, choice) : { data: remote ?? initial, conflicts: [] };
      if (merged.conflicts.length && !choice) return publish('conflict', `发现 ${merged.conflicts.length} 项双端冲突，已暂停；请选择冲突项使用哪一端`, merged.conflicts);
      const data = validateSnapshot(merged.data);
      const upload = !remote || stable(data) !== stable(remote);
      await assertUnchanged(initial);
      if (upload) {
        if (remote && !(transport.acceptsEtag?.(response.etag) ?? strongEtag(response.etag))) throw new Error('网盘未返回强 ETag，为避免覆盖其他电脑已禁止上传');
        if (!initialize) { const made = await transport.request('MKCOL', ''); checkCloudStatus(made.status, [201, 405], made.body); }
        if (transport.guardedWrite) {
          await assertUnchanged(initial);
          await transport.guardedWrite(encodeSyncDocument(data, options.expanded ? 2 : 1), remote ? response.etag : null);
        } else {
          if (verifiedIdentity !== transport.identity) { await verifyConditionalWrites(transport); verifiedIdentity = transport.identity; }
          await assertUnchanged(initial);
          const result = await transport.request('PUT', name, encodeSyncDocument(data, options.expanded ? 2 : 1), remote ? { 'If-Match': response.etag! } : { 'If-None-Match': '*' });
          checkCloudStatus(result.status, [200, 201, 204], result.body);
        }
      }
      await assertUnchanged(initial);
      // Keep a credential-free local recovery copy before any restore or merge.
      if (stable(initial) !== stable(data)) {
        await writeState('backup', { at: (options.now ?? (() => new Date().toISOString()))(), data: initial });
        status.revision += 1;
        await local.apply(data, initial);
      }
      assertActive();
      if (!base || stable(base) !== stable(data)) await writeState('checkpoint', { identity: transport.identity, base: data } satisfies Checkpoint);
      status.lastSuccess = (options.now ?? (() => new Date().toISOString()))();
      return publish('ok', remote && !base ? '已恢复云端设置和词库；请重新打开设置及词库窗口查看' : '设置和词库同步完成；已打开的窗口请重新打开后编辑');
    } catch (error) {
      // Transport exceptions are deliberately sanitized before reaching this layer.
      return publish('error', error instanceof Error ? error.message : '同步失败，请稍后重试');
    }
  }
  const sync = (initialize = false, choice?: 'local' | 'remote'): Promise<SyncStatus> => {
    if (running) return running;
    running = perform(initialize, choice).finally(() => { running = null; });
    return running;
  };
  return {
    enabled,
    setEnabled(value: boolean) { prefs.set('cloudSync.enabled', value); if (!value) publish('disabled', '自动同步已关闭'); },
    status: () => ({ ...status, conflicts: [...status.conflicts] }),
    subscribe(listener: (status: SyncStatus) => void) { listeners.add(listener); listener(status); return () => { listeners.delete(listener); }; },
    sync,
    start() {
      stopped = false;
      if (!timer) timer = setInterval(() => { if (enabled()) void sync(options.expanded === true); }, 2 * 60 * 1000);
      timer.unref?.();
      // Runs on hot installation too; no dependency on a past Zotero sync event.
      return sync(options.expanded === true);
    },
    async stop() { stopped = true; if (timer) clearInterval(timer); timer = null; if (running) await running; },
  };
}
export type CloudSync = ReturnType<typeof createCloudSync>;
