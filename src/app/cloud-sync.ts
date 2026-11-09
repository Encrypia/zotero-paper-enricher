import type { PrefAccess } from './adapters/prefs.js';
import { readJsonPref, writeJsonPref } from './adapters/prefs.js';
import { checkCloudStatus, strongEtag, verifyConditionalWrites, type CloudTransport } from './adapters/cloud-webdav.js';
import { encodeSyncDocument, mergeSync, mergeExpandedSync, parseSyncDocument, stable, validateSnapshot, type SyncSnapshot } from './cloud-sync-model.js';
import { readIncrementalRemote, writeIncrementalRemote, type RemoteHead } from './cloud-sync-incremental.js';
import type { CloudSyncState } from './cloud-sync-state.js';

export interface SyncLocalData {
  capture(): Promise<SyncSnapshot>;
  /** Must reject if local content no longer equals expected. */
  apply(data: SyncSnapshot, expected: SyncSnapshot): Promise<void>;
}
export interface SyncStatus { kind: 'idle' | 'syncing' | 'ok' | 'error' | 'conflict' | 'empty' | 'disabled'; message: string; conflicts: string[]; lastSuccess: string | null; revision: number }
interface Checkpoint { identity: string; base: SyncSnapshot; revision?: number; fingerprint?: string | null }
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
  const name = 'settings-v1.json';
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
      const sameIdentity = Boolean(saved && (saved.identity === transport.identity
        || (transport.identityAliases ?? []).includes(saved.identity)));
      // 身份来自旧目录时，本地基线仍然有效（云端还是同一个），只是文件在旧位置。
      let base = sameIdentity ? validateSnapshot(saved!.base) : null;
      const savedRevision = sameIdentity && Number.isInteger(saved!.revision) ? saved!.revision! : null;
      const savedFingerprint = sameIdentity && typeof saved!.fingerprint === 'string' ? saved!.fingerprint : null;
      const ensureDirectory = async () => {
        if (transport.ensureDirectory) return transport.ensureDirectory();
        const made = await transport.request('MKCOL', '');
        checkCloudStatus(made.status, [201, 405], made.body);
      };
      let remote: SyncSnapshot | null = null;
      let remoteHead: RemoteHead | null = null;
      let remoteEtag: string | null = null;
      let legacySettings: SyncSnapshot | null = null;
      let legacyBody: string | undefined;
      if (options.expanded) {
        const readRemote = () => readIncrementalRemote({
          transport, base, revision: savedRevision, fingerprint: savedFingerprint, initialize,
          ensureDirectory,
        });
        let read = await readRemote();
        // The plugin folder moved under zotero/; adopt the old root-level files once, server-side,
        // and only for a machine that already synced (a brand-new cloud has nothing to adopt).
        if (!read.head && !read.data && !read.legacySettings && base && transport.adoptLegacy) {
          await ensureDirectory();
          const moved = await transport.adoptLegacy(['data-v2.json', 'settings-v1.json']);
          if (moved.length) read = await readRemote();
          else {
            const leftovers = (await transport.probeLegacy?.(['data-v2.json', 'settings-v1.json'])) ?? [];
            if (leftovers.length) {
              throw new Error(
                `网盘不允许移动旧的同步文件，已停止上传。请手动把旧目录 paper-enricher-sync/ 中的 ${leftovers.join('、')} `
                + '移到 zotero/paper-enricher-sync/ 后再同步；这样不会重传整份数据。',
              );
            }
            // 旧目录确实没有文件：这就是一个空云端，按首次上传处理（不会覆盖任何内容）。
            base = null;
          }
        }
        remote = read.data;
        remoteHead = read.head;
        remoteEtag = read.etag;
        legacySettings = read.legacySettings ?? null;
        legacyBody = read.legacyBody;
        if (!remote && !legacySettings && base) throw new Error('原有云端同步文件已丢失，已停止上传；请恢复网盘文件后重试');
        if (!remote && !legacySettings && !initialize) return publish('empty', '云端尚无插件数据；请在保存好设置的电脑上点击“立即同步 / 首次上传”');
      } else {
        // Some WebDAV servers return 409 for a file whose parent collection does not exist.
        // Only an explicit first-upload action may create that plugin-specific collection.
        if (initialize) await ensureDirectory();
        let response = await transport.request('GET', name);
        if (initialize && response.status === 409) {
          await ensureDirectory();
          response = await transport.request('GET', name);
        }
        assertActive();
        checkCloudStatus(response.status, [200, 404], response.body);
        if (response.status === 404 && base) throw new Error('原有云端同步文件已丢失，已停止上传；请恢复网盘文件后重试');
        if (response.status === 404 && !initialize) return publish('empty', '云端尚无插件数据；请在保存好设置的电脑上点击“立即同步 / 首次上传”');
        remote = response.status === 200 ? parseSyncDocument(response.body) : null;
        remoteEtag = response.etag;
      }
      // New installations restore the complete remote scope. Local defaults never enter the upload path.
      const localRecords = Object.fromEntries(Object.entries(initial).filter(([key]) => key.startsWith('record:') || key.startsWith('archive:')));
      const merged = options.expanded
        ? remote ? mergeExpandedSync(base ?? {}, base ? initial : localRecords, remote)
          : legacySettings ? { data: { ...legacySettings, ...localRecords }, conflicts: [] }
            : { data: initial, conflicts: [] }
        : remote && base ? mergeSync(base, initial, remote, choice) : { data: remote ?? initial, conflicts: [] };
      if (merged.conflicts.length && !choice) return publish('conflict', `发现 ${merged.conflicts.length} 项双端冲突，已暂停；请选择冲突项使用哪一端`, merged.conflicts);
      const data = validateSnapshot(merged.data);
      const upload = options.expanded
        ? !remoteHead ? Boolean(remote || legacySettings || initialize) : Boolean(remote && stable(data) !== stable(remote))
        : !remote || stable(data) !== stable(remote);
      await assertUnchanged(initial);
      let newRevision: number | null = options.expanded ? remoteHead?.revision ?? savedRevision : null;
      let newFingerprint: string | null = options.expanded ? remoteHead?.snapshot.hash ?? savedFingerprint : null;
      if (upload) {
        if (options.expanded) {
          await assertUnchanged(initial);
          const written = await writeIncrementalRemote({
            transport, data,
            remote: { head: remoteHead, etag: remoteEtag, data: remote, legacyBody, legacySettings: legacySettings ?? undefined },
            ensureDirectory,
          });
          newRevision = written.head.revision;
          newFingerprint = written.head.snapshot.hash;
          remoteEtag = written.etag;
        } else {
          if (remote && !(transport.acceptsEtag?.(remoteEtag) ?? strongEtag(remoteEtag))) throw new Error('网盘未返回强 ETag，为避免覆盖其他电脑已禁止上传');
          if (!initialize) await ensureDirectory();
          if (transport.guardedWrite) {
            await assertUnchanged(initial);
            await transport.guardedWrite(encodeSyncDocument(data, 1), remote ? remoteEtag : null);
          } else {
            if (verifiedIdentity !== transport.identity) { await verifyConditionalWrites(transport); verifiedIdentity = transport.identity; }
            await assertUnchanged(initial);
            const result = await transport.request('PUT', name, encodeSyncDocument(data, 1), remote ? { 'If-Match': remoteEtag! } : { 'If-None-Match': '*' });
            checkCloudStatus(result.status, [200, 201, 204], result.body);
          }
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
      if (!base || stable(base) !== stable(data) || newRevision !== savedRevision || newFingerprint !== savedFingerprint) {
        await writeState('checkpoint', {
          identity: transport.identity,
          base: data,
          revision: newRevision ?? undefined,
          fingerprint: newFingerprint,
        } satisfies Checkpoint);
      }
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
