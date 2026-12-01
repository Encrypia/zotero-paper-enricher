import type { PrefAccess } from './adapters/prefs.js';
import { readJsonPref, writeJsonPref } from './adapters/prefs.js';
import { canResumeFrom, type LifecyclePhase, type StopReason } from '../contracts/state.js';
import type { OutcomeStatus } from '../contracts/status.js';
import { createExclusiveTask } from '../core/index.js';
import { checkCloudStatus, strongEtag, verifyConditionalWrites, type CloudTransport } from './adapters/cloud-webdav.js';
import { encodeSyncDocument, mergeSync, mergeExpandedSync, parseSyncDocument, stable, validateSnapshot, type SyncSnapshot } from './cloud-sync-model.js';
import { readIncrementalRemote, writeIncrementalRemote, type RemoteHead } from './cloud-sync-incremental.js';
import type { CloudSyncState } from './cloud-sync-state.js';

export interface SyncLocalData {
  capture(): Promise<SyncSnapshot>;
  /** Must reject if local content no longer equals expected. */
  apply(data: SyncSnapshot, expected: SyncSnapshot): Promise<void>;
}
/** 云同步的旧状态词汇：界面与测试仍读它，但不再作为唯一真相。 */
export type SyncKind = 'idle' | 'syncing' | 'ok' | 'error' | 'conflict' | 'empty' | 'disabled';

/**
 * 旧状态 → canonical 生命周期（v1.7.0）。
 *
 * 这张表是“并入 contracts/state.ts 词汇”的唯一翻译点：
 * 状态机、UI、日志统一读 `phase`/`outcome`/`reason`，旧 `kind` 由它派生，
 * 因此不会出现“同一件事在两套词表里各有一个说法”。
 */
export const SYNC_LIFECYCLE: Readonly<
  Record<SyncKind, { phase: LifecyclePhase; outcome: OutcomeStatus | null; reason: StopReason | null }>
> = {
  idle: { phase: 'idle', outcome: null, reason: null },
  syncing: { phase: 'running', outcome: null, reason: null },
  ok: { phase: 'done', outcome: 'success', reason: null },
  // 同步失败的具体原因在 message 里；canonical 原因用 unknown，表示不可自动继续。
  error: { phase: 'stopped', outcome: 'failed', reason: 'unknown' },
  conflict: { phase: 'paused', outcome: null, reason: 'conflict' },
  empty: { phase: 'done', outcome: 'not_found', reason: 'no_material' },
  disabled: { phase: 'idle', outcome: 'not_requested', reason: null },
};

export interface SyncStatus {
  /** @deprecated v1.7.0：请读 `phase`/`outcome`/`reason`；该字段仅保留兼容。 */
  kind: SyncKind;
  /** 生命周期相位（contracts/state.ts）。 */
  phase: LifecyclePhase;
  /** 最近一次结果；同步中/未开始为 null。 */
  outcome: OutcomeStatus | null;
  /** 停止或暂停原因；决定 `canResume`。 */
  reason: StopReason | null;
  /** 由 reason 推导，界面不必再判断一次。 */
  canResume: boolean;
  message: string;
  conflicts: string[];
  lastSuccess: string | null;
  revision: number;
}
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
  let status: SyncStatus = (() => {
    const lifecycle = SYNC_LIFECYCLE.idle;
    return {
      kind: 'idle',
      ...lifecycle,
      canResume: canResumeFrom(lifecycle.reason),
      message: '尚未同步',
      conflicts: [],
      lastSuccess: null,
      revision: 0,
    };
  })();
  const listeners = new Set<(status: SyncStatus) => void>();
  /** 同一时刻只跑一个同步流程；并发调用拿到同一个结果，而不是各跑一遍。 */
  const syncTask = createExclusiveTask<SyncStatus>({ mode: 'share' });
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let verifiedIdentity: string | null = null;
  const enabled = () => prefs.get('cloudSync.enabled') !== false;
  const publish = (kind: SyncKind, message: string, conflicts: string[] = []) => {
    const lifecycle = SYNC_LIFECYCLE[kind];
    status = { ...status, kind, ...lifecycle, canResume: canResumeFrom(lifecycle.reason), message, conflicts };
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
      // 维护动作要剔除的键（冲突归档）：从本次上传内容里去掉，
      // diff 会把它们当成删除（null）发到云端；下一次合并就不会再回来。
      const pruneKeys = (await readState('prune') as string[] | null) ?? [];
      let data = validateSnapshot(merged.data);
      if (options.expanded && pruneKeys.length) {
        const kept: SyncSnapshot = Object.create(null) as SyncSnapshot;
        for (const [key, value] of Object.entries(data)) if (!pruneKeys.includes(key)) kept[key] = value;
        data = validateSnapshot(kept);
      }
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
            // 剔除归档后强制重写快照：否则旧的大快照和旧分段会一直留在网盘上。
            compact: pruneKeys.length > 0,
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
      if (pruneKeys.length) await writeState('prune', []);
      status.lastSuccess = (options.now ?? (() => new Date().toISOString()))();
      return publish('ok', remote && !base ? '已恢复云端设置和词库；请重新打开设置及词库窗口查看' : '设置和词库同步完成；已打开的窗口请重新打开后编辑');
    } catch (error) {
      // Transport exceptions are deliberately sanitized before reaching this layer.
      return publish('error', error instanceof Error ? error.message : '同步失败，请稍后重试');
    }
  }
  const sync = (initialize = false, choice?: 'local' | 'remote'): Promise<SyncStatus> =>
    syncTask.run(() => perform(initialize, choice));
  /**
   * 清理冲突归档并重写云端快照。
   *
   * 冲突归档（`archive:*`）是合并时保留的双端旧值，一旦写入快照就会被
   * 三方合并一直带上去（界面也没有入口查看）。这里把它们从本机 carry 与
   * 下一次同步内容里去掉，并强制重写一份当前数据的完整快照，
   * 顺便把旧格式（未压缩）的记录一并换成当前格式。
   */
  /**
   * 从云端快照里清掉满足条件的键（下一次同步以 `null` 传播删除）。
   * 供「把设置改放 Zotero 笔记」这类迁移用：本机不再上传这些键，云端也要一并删。
   */
  const pruneWhere = async (match: (key: string) => boolean): Promise<{ removed: number; bytes: number }> => {
    const saved = await readState('checkpoint') as Checkpoint | null;
    const base = saved ? validateSnapshot(saved.base) : {};
    return pruneKeys(Object.keys(base).filter(match));
  };
  /**
   * 从云端快照里清掉指定键（下一次同步以 `null` 传播删除）。
   * 供「把设置改放 Zotero 笔记」这类迁移用：本机不再上传这些键，云端也要一并删。
   */
  const pruneKeys = async (candidates: Iterable<string>): Promise<{ removed: number; bytes: number }> => {
    const saved = await readState('checkpoint') as Checkpoint | null;
    const base = saved ? validateSnapshot(saved.base) : {};
    const wanted = new Set(candidates);
    const keys = Object.keys(base).filter(key => wanted.has(key));
    if (!keys.length) return { removed: 0, bytes: 0 };
    const bytes = keys.reduce((total, key) => total + JSON.stringify(base[key]).length, 0);
    const drop = new Set(keys);
    const carried = validateSnapshot((await readState('carry') as SyncSnapshot | null) ?? {});
    const nextCarry: SyncSnapshot = Object.create(null) as SyncSnapshot;
    for (const [key, value] of Object.entries(carried)) if (!drop.has(key)) nextCarry[key] = value;
    await writeState('carry', nextCarry);
    const pending = new Set((await readState('prune') as string[] | null) ?? []);
    for (const key of keys) pending.add(key);
    await writeState('prune', [...pending]);
    return { removed: keys.length, bytes };
  };
  /** 清理冲突归档（旧行为）。 */
  const pruneArchives = async (): Promise<{ removed: number; bytes: number }> => {
    const saved = await readState('checkpoint') as Checkpoint | null;
    const base = saved ? validateSnapshot(saved.base) : {};
    return pruneKeys(Object.keys(base).filter(key => key.startsWith('archive:')));
  };
  return {
    enabled,
    pruneKeys,
    pruneWhere,
    pruneArchives,
    setEnabled(value: boolean) { prefs.set('cloudSync.enabled', value); if (!value) publish('disabled', '自动同步已关闭'); },
    status: () => ({ ...status, conflicts: [...status.conflicts] }),
    subscribe(listener: (status: SyncStatus) => void) { listeners.add(listener); listener(status); return () => { listeners.delete(listener); }; },
    sync,
    start(choice?: 'local' | 'remote') {
      stopped = false;
      if (!timer) timer = setInterval(() => { if (enabled()) void sync(options.expanded === true); }, 2 * 60 * 1000);
      timer.unref?.();
      // Runs on hot installation too; no dependency on a past Zotero sync event.
      return sync(options.expanded === true, choice);
    },
    async stop() { stopped = true; if (timer) clearInterval(timer); timer = null; await syncTask.idle(); },
  };
}
export type CloudSync = ReturnType<typeof createCloudSync>;
