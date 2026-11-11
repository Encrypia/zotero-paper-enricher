import type { RuntimeItem, RuntimeZotero } from './runtime.js';
import type { StorageBackend, StoredRecordEnvelope } from '../modules/storage/index.js';
import {
  buildNoteData, canonicalJson, createNoteMirror, isSharedRecord, NOTE_TITLE, type NoteData, type NoteMirror, type NoteRecord,
} from './adapters/zotero-note-mirror.js';
import type { SyncLocalData } from './cloud-sync.js';
import { planRestore, type MirroredRecord } from './note-restore.js';
import { mergeSync, type SyncSnapshot } from './cloud-sync-model.js';

/** 参与笔记同步的记录类型（与计划一致：条目的全部记录）。 */
export const NOTE_RECORD_KINDS = ['affiliation', 'ai_note', 'keyword_index', 'abstract', 'citations', 'metrics'] as const;

/** 设置快照的稳定比较：键排序后序列化。 */
const stableSnapshot = (value: unknown): string => canonicalJson(value ?? null);

/** 让出一次事件循环：批量写笔记时给 Zotero 主线程留出处理时间。 */
const yieldToEventLoop = (): Promise<void> => new Promise(resolve => {
  const timer = setTimeout(resolve, 0) as unknown as { unref?: () => void };
  timer.unref?.();
});

/** 引文 DOI 列表在笔记里改用换行分隔的字符串：JSON 数组的引号/逗号太占位置，约省 25%。 */
function compactPayload(kind: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (kind !== 'citations' || !Array.isArray(payload.doiList)) return payload;
  const { doiList, ...rest } = payload as { doiList: Array<string | null> } & Record<string, unknown>;
  return { ...rest, dois: doiList.map(value => value ?? '').join('\n') };
}

/** 还原成 `doiList`（与本机记录保持同一形状，否则合并会误判冲突）。 */
function expandPayload(kind: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (kind !== 'citations' || typeof payload.dois !== 'string') return payload;
  const { dois, ...rest } = payload as { dois: string } & Record<string, unknown>;
  return { ...rest, doiList: dois === '' ? [] : dois.split('\n').map(value => (value === '' ? null : value)) };
}

/** 把一份笔记数据里的记录还原成本机形状。 */
function expandNoteData(data: NoteData): NoteData {
  const records: NoteData['records'] = {};
  for (const [kind, value] of Object.entries(data.records)) {
    if (isSharedRecord(kind)) {
      const bucket: Record<string, NoteRecord> = {};
      for (const [key, record] of Object.entries(value as Record<string, NoteRecord>)) {
        bucket[key] = { ...record, payload: expandPayload(kind, record.payload) };
      }
      records[kind] = bucket;
      continue;
    }
    const record = value as NoteRecord;
    records[kind] = { ...record, payload: expandPayload(kind, record.payload) };
  }
  return { ...data, records };
}

export interface NotePushStats { notes: number; written: number; skipped: number; records: number; orphans: number; skippedOrphans: number }
export interface NotePullStats { notes: number; applied: number; kept: number; conflicts: string[]; protectedKeys: string[] }

export interface NoteSync {
  enabled(): boolean;
  /** 本机记录 → 笔记（每个条目一条 + 一条库级）。 */
  /** 增量推送：只重建变更记录所属的笔记；没有变更就什么都不做。 */
  push(): Promise<NotePushStats>;
  /** 完整推送：读全库记录并重建全部笔记。只由设置里的「完整推送」按钮与首次迁移调用。 */
  pushAll(): Promise<NotePushStats>;
  /** 只重写库级「期刊信息」分页笔记（指标记录变化时用）。 */
  pushJournalPages(): Promise<NotePushStats>;
  /** 笔记 → 本机记录（按 updatedAt 合并，保护人工编辑）。 */
  pull(): Promise<NotePullStats>;
  /** 记录写入后调用：合并成一次延后写入，避免每条记录都 save 一次。 */
  /** `touched` 传变更过的记录：有它就走增量推送，只重建受影响的笔记。 */
  schedule(delayMs?: number, touched?: { kind: string; key: string }): void;
  /** 条目被彻底删除后调用：延后清理无归属记录。 */
  schedulePurge(delayMs?: number): void;
  /** 条目新建/删除后调用：丢掉条目索引缓存。 */
  invalidateIndex(): void;
  /** 删除本库全部镜像笔记，返回删除条数。 */
  cleanup(): Promise<number>;
  /** 库级笔记：孤儿记录 + 设置快照。 */
  pushLibrary(libraryId: number, orphanRecords: Array<{ kind: string; key: string; schemaVersion: string; updatedAt: string; payload: Record<string, unknown> }>): Promise<{ written: boolean; noteId: number | null } | null>;
  /** 只推送设置（模块设置/界面偏好/词库）到库级笔记。 */
  pushSettings(): Promise<{ written: boolean; conflicts: string[] }>;
  /** 只从库级笔记还原设置。 */
  pullSettings(): Promise<{ applied: boolean; conflicts: string[] }>;
  /** 清理无归属记录（条目已删/被合并、或作品从不在库）。 */
  purgeOrphans(): Promise<{ removed: number; byKind: Record<string, number> }>;
  mirror(): NoteMirror;
}

function normalizeDoi(value: string | null | undefined): string | null {
  const clean = (value ?? '').trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '');
  return /^10\.\d{4,9}\/\S+$/.test(clean) ? clean : null;
}

function normalizeIssn(value: string | null | undefined): string[] {
  const out: string[] = [];
  const clean = (value ?? '').toUpperCase();
  for (const match of clean.match(/\d{4}-?\d{3}[\dX]/g) ?? []) out.push(`${match.slice(0, 4)}-${match.slice(-4)}`);
  return out;
}

interface HostIndex {
  byItem: Map<string, RuntimeItem>;
  byDoi: Map<string, RuntimeItem[]>;
  byJournal: Map<string, RuntimeItem[]>;
}

export function createNoteSync(options: {
  zotero: RuntimeZotero;
  backend: StorageBackend;
  enabled: () => boolean;
  now?: () => string;
  /** 设置/界面偏好/词库的快照与应用通道（与 WebDAV 共用同一套逻辑）。 */
  settings?: SyncLocalData;
  /** 三方合并用的基线快照存储；缺省不合并。 */
  state?: { read(key: string): Promise<unknown>; write(key: string, value: unknown): Promise<void> };
}): NoteSync {
  const mirror = createNoteMirror(options.zotero);
  const now = options.now ?? (() => new Date().toISOString());
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 正在推送：重叠调用只记标记，避免同时计算全库。 */
  let pushing = false;
  let pushAgain = false;
  /** 条目索引缓存：每次推送都重建要遍历上千条目，改成带 TTL 的缓存。 */
  let indexCache: { libraryId: number; at: number; index: HostIndex } | null = null;
  const INDEX_TTL_MS = 30_000;
  let purgeTimer: ReturnType<typeof setTimeout> | null = null;
  /** ???????putRecord ???????????????????????? */
  const dirty = new Map<string, { kind: string; key: string }>();

  const libraries = (): number[] => {
    const all = options.zotero.Libraries?.getAll?.() ?? [];
    const ids = all.map(entry => entry.libraryID).filter(id => Number.isInteger(id));
    return ids.length ? [...new Set(ids)] : [options.zotero.Libraries?.userLibraryID ?? 1];
  };

  const indexOf = async (libraryId: number): Promise<HostIndex> => {
    if (indexCache && indexCache.libraryId === libraryId && Date.now() - indexCache.at < INDEX_TTL_MS) return indexCache.index;
    const index: HostIndex = { byItem: new Map(), byDoi: new Map(), byJournal: new Map() };
    const ids = (await options.zotero.Items?.getAll?.(libraryId, true, false, true)) ?? [];
    let seen = 0;
    for (const id of ids) {
      // 整库上千条目：每 100 条让出一次事件循环，避免同步加载把界面卡住。
      if (++seen % 100 === 0) await yieldToEventLoop();
      const item = options.zotero.Items?.get(id);
      if (!item || item.deleted) continue;
      index.byItem.set(`${item.libraryID}/${item.key}`, item);
      const doi = normalizeDoi(item.getField('DOI'));
      if (doi) index.byDoi.set(doi, [...(index.byDoi.get(doi) ?? []), item]);
      const journals = [...normalizeIssn(item.getField('ISSN')), item.getField('publicationTitle')?.trim().toLowerCase()].filter((value): value is string => Boolean(value));
      for (const journal of journals) index.byJournal.set(journal, [...(index.byJournal.get(journal) ?? []), item]);
    }
    indexCache = { libraryId, at: Date.now(), index };
    return index;
  };

  /** ???????????????????????? DOI/????? */
  const invalidateIndex = (): void => { indexCache = null; };

  const readRecords = async (): Promise<StoredRecordEnvelope[]> => {
    const out: StoredRecordEnvelope[] = [];
    for (const kind of NOTE_RECORD_KINDS) {
      const records = await options.backend.listRecords(kind, { compactCitations: true });
      out.push(...records);
    }
    return out;
  };

  const SETTINGS_BASE_KEY = 'settingsBase';

  /**
   * 已停止同步的设置项：关键词词库、词条别名、待处理新词。
   *
   * 该功能不再维护，笔记里也不该再占位置；但本机偏好保留原样，不被还原流程清空。
   */
  const DROPPED_SETTING_PREFIXES = ['term:', 'alias:'];
  const isDroppedSetting = (key: string): boolean => key === 'pending' || DROPPED_SETTING_PREFIXES.some(prefix => key.startsWith(prefix));
  const withoutDroppedSettings = (snapshot: SyncSnapshot): SyncSnapshot =>
    Object.fromEntries(Object.entries(snapshot).filter(([key]) => !isDroppedSetting(key)));
  const onlyDroppedSettings = (snapshot: SyncSnapshot): SyncSnapshot =>
    Object.fromEntries(Object.entries(snapshot).filter(([key]) => isDroppedSetting(key)));

  const readSettingsBase = async (): Promise<SyncSnapshot> => {
    if (!options.state) return {};
    const saved = await options.state.read(SETTINGS_BASE_KEY);
    return (saved && typeof saved === 'object' ? saved : {}) as SyncSnapshot;
  };

  const saveSettingsBase = async (snapshot: SyncSnapshot): Promise<void> => {
    if (!options.state) return;
    await options.state.write(SETTINGS_BASE_KEY, snapshot);
  };

  /**
   * 设置合并规则：
   * - 有基线 → 三方合并（双端都改同一项时保留本机并记冲突）；
   * - 没有基线（第一次开启 / 新机器）→ **以笔记为准**：本机此时通常只是默认值，
   *   这也是「打开开关就能拿到另一台机器的设置」的预期行为。
   */
  const mergeSettings = (base: SyncSnapshot, local: SyncSnapshot, remote: SyncSnapshot): { data: SyncSnapshot; conflicts: string[] } => {
    if (Object.keys(base).length) return mergeSync(base, local, remote);
    if (Object.keys(remote).length) return { data: remote, conflicts: [] };
    return { data: local, conflicts: [] };
  };

  /** 本机设置快照；有库级笔记时按上面规则合并。 */
  const settingsSnapshot = async (): Promise<{ local: SyncSnapshot; merged: SyncSnapshot; conflicts: string[] }> => {
    const local = withoutDroppedSettings((await options.settings!.capture()) as SyncSnapshot);
    const libraryId = options.zotero.Libraries?.userLibraryID ?? 1;
    const existing = await mirror.readLibrary(libraryId);
    const remote = withoutDroppedSettings((existing?.data.settings ?? {}) as SyncSnapshot);
    const base = withoutDroppedSettings(await readSettingsBase());
    const merged = mergeSettings(base, local, remote);
    return { local, merged: withoutDroppedSettings(merged.data), conflicts: merged.conflicts };
  };

  const pullSettings = async (): Promise<{ applied: boolean; conflicts: string[] }> => {
    if (!options.settings) return { applied: false, conflicts: [] };
    const libraryId = options.zotero.Libraries?.userLibraryID ?? 1;
    const existing = await mirror.readLibrary(libraryId);
    const remote = existing?.data.settings ? withoutDroppedSettings(existing.data.settings as SyncSnapshot) : null;
    if (!remote) return { applied: false, conflicts: [] };
    const current = (await options.settings.capture()) as SyncSnapshot;
    const local = withoutDroppedSettings(current);
    const base = withoutDroppedSettings(await readSettingsBase());
    const merged = mergeSettings(base, local, remote);
    // 停止同步的项按本机原值回填，避免还原流程把它们当成"要删除"。
    const target = { ...withoutDroppedSettings(merged.data), ...onlyDroppedSettings(current) };
    if (stableSnapshot(target) !== stableSnapshot(current)) {
      await options.settings.apply(target, current);
    }
    await saveSettingsBase(withoutDroppedSettings(merged.data));
    return { applied: true, conflicts: merged.conflicts };
  };

  /**
   * 增量推送：只重建「被写入的那条记录」所属的笔记。
   *
   * 之前每次 `push()` 都会读全库记录 + 重建全部笔记；其实我们已经在 `putRecord` 钩子里
   * 拿到了变更的 `{kind, key}`，可以只动受影响的宿主：
   * - 条目作用域记录（affiliation / ai_note / keyword_index / abstract）→ 按 key 直接找到条目；
   * - 引文图（共享记录）→ 按 DOI 找到宿主，并只让 itemKey 最小的那个持有；
   * - 期刊指标属于库级分页笔记，需要全局重排，直接回落全量推送。
   *
   * 返回 null 表示"这次不能增量"（找不到宿主 / 涉及库级笔记 / 索引缺失），由调用方回落全量。
   */
  /** ???????????????????????????? */
  const PULL_STAMPS_KEY = 'pullStamps';
  const readPullStamps = async (): Promise<Map<number, string>> => {
    try {
      const raw = await options.state?.read(PULL_STAMPS_KEY);
      if (!raw || typeof raw !== 'object') return new Map();
      const out = new Map<number, string>();
      for (const [id, stamp] of Object.entries(raw as Record<string, unknown>)) {
        const noteId = Number(id);
        if (Number.isInteger(noteId) && typeof stamp === 'string') out.set(noteId, stamp);
      }
      return out;
    } catch {
      return new Map();
    }
  };
  const writePullStamps = async (stamps: Map<number, string>): Promise<void> => {
    try {
      await options.state?.write(PULL_STAMPS_KEY, Object.fromEntries(stamps));
    } catch {
      /* 版本戳只是加速用，写不进去就下次全量扫描 */
    }
  };

  const pushTargeted = async (batch: Array<{ kind: string; key: string }>): Promise<NotePushStats | null> => {
    if (!batch.length) return null;
    // 期刊指标会改变库级分页，交给全量推送处理。
    if (batch.some(entry => entry.kind === 'metrics')) return null;
    const libraryId = options.zotero.Libraries?.userLibraryID ?? 1;
    let index: HostIndex;
    try {
      index = await indexOf(libraryId);
    } catch {
      return null;
    }
    const hosts = new Map<string, RuntimeItem>();
    for (const entry of batch) {
      if (entry.kind === 'abstract') continue;
      if (isSharedRecord(entry.kind)) {
        const doi = normalizeDoi(entry.key.split('|')[0]!.replace(/^doi:/, ''));
        const candidates = doi ? index.byDoi.get(doi) ?? [] : [];
        const owner = candidates.length ? ownerOf(candidates) : null;
        if (!owner) return null;
        hosts.set(`${owner.libraryID}/${owner.key}`, owner);
        continue;
      }
      const item = index.byItem.get(entry.key);
      if (!item) return null;
      hosts.set(entry.key, item);
    }
    if (!hosts.size) return { notes: 0, written: 0, skipped: 0, records: batch.length, orphans: 0, skippedOrphans: 0 };

    const stats: NotePushStats = { notes: 0, written: 0, skipped: 0, records: batch.length, orphans: 0, skippedOrphans: 0 };
    let processed = 0;
    for (const item of hosts.values()) {
      const entries = await recordsOfHost(item, index);
      const data = buildNoteData({
        host: { kind: 'item', libraryId: item.libraryID, itemKey: item.key },
        records: entries, writtenAt: now(),
      });
      const result = await mirror.write(item, data, { writtenAt: now() });
      stats.notes += 1;
      if (result.written) stats.written += 1; else stats.skipped += 1;
      processed += 1;
      if (processed % 10 === 0) await yieldToEventLoop();
    }
    return stats;
  };

  /**
   * 单个宿主自己的记录（不读全库）：条目作用域按 key 直接取，引文图按 DOI 取并核对归属。
   */
  const recordsOfHost = async (item: RuntimeItem, index: HostIndex): Promise<MirroredRecord[]> => {
    const entries: MirroredRecord[] = [];
    const add = async (kind: string, key: string): Promise<void> => {
      const record = await options.backend.getRecord(kind as never, key).catch(() => null);
      if (!record) return;
      entries.push({
        kind: record.kind,
        key: record.key,
        schemaVersion: record.schemaVersion ?? '1.0.0',
        updatedAt: record.updatedAt ?? now(),
        payload: compactPayload(record.kind, record.payload as Record<string, unknown>),
      });
    };
    const itemKey = `${item.libraryID}/${item.key}`;
    for (const kind of ['affiliation', 'ai_note', 'keyword_index']) await add(kind, itemKey);
    const doi = normalizeDoi(item.getField('DOI'));
    if (doi) {
      const candidates = index.byDoi.get(doi) ?? [];
      const owner = candidates.length ? ownerOf(candidates) : null;
      if (owner && owner.key === item.key) {
        for (const direction of ['references', 'citations']) await add('citations', `doi:${doi}|${direction}`);
      }
    }
    return entries;
  };

  return {
    enabled: options.enabled,
    mirror: () => mirror,

    /**
     * 增量推送：只重建脏集合里那些记录所属的笔记。
     *
     * 没有脏记录就什么都不做——全量重建只由设置里的「完整推送」触发（`pushAll()`）。
     */
    async push() {
      const empty: NotePushStats = { notes: 0, written: 0, skipped: 0, records: 0, orphans: 0, skippedOrphans: 0 };
      if (pushing) {
        pushAgain = true;
        return empty;
      }
      const batch = [...dirty.values()];
      dirty.clear();
      if (!batch.length) return empty;
      pushing = true;
      try {
        let stats: NotePushStats | null = null;
        const itemBatch = batch.filter(entry => entry.kind !== 'metrics');
        if (itemBatch.length) stats = await pushTargeted(itemBatch);
        if (batch.some(entry => entry.kind === 'metrics')) {
          // 期刊指标属于库级分页笔记：只重写库级，不碰条目笔记。
          const journals = await this.pushJournalPages();
          stats = stats
            ? { ...stats, notes: stats.notes + journals.notes, written: stats.written + journals.written, skipped: stats.skipped + journals.skipped, orphans: stats.orphans + journals.orphans }
            : journals;
        }
        return stats ?? empty;
      } finally {
        pushing = false;
        if (pushAgain) { pushAgain = false; this.schedule(1000); }
      }
    },

    /** 只重写库级「期刊信息」分页笔记（指标记录变化时用）。 */
    async pushJournalPages(): Promise<NotePushStats> {
      const journalRecords = await options.backend.listRecords('metrics', {});
      const libraryId = options.zotero.Libraries?.userLibraryID ?? 1;
      const library = await this.pushLibrary(libraryId, journalRecords.map(record => ({
        kind: record.kind, key: record.key,
        schemaVersion: record.schemaVersion ?? '1.0.0',
        updatedAt: record.updatedAt ?? now(),
        payload: record.payload as Record<string, unknown>,
      })));
      return {
        notes: library ? 1 : 0,
        written: library?.written ? 1 : 0,
        skipped: library && !library.written ? 1 : 0,
        records: journalRecords.length,
        orphans: journalRecords.length,
        skippedOrphans: 0,
      };
    },

    /** 全量推送：读全库记录、重建全部笔记。只由「完整推送」按钮与首次迁移调用。 */
    async pushAll() {
      if (pushing) {
        // 上一次还在推：记下标记，等它结束后补一次，不重叠算。
        pushAgain = true;
        return { notes: 0, written: 0, skipped: 0, records: 0, orphans: 0, skippedOrphans: 0 };
      }
      pushing = true;
      try {
      dirty.clear();
      const records = await readRecords();
      const stats: NotePushStats = { notes: 0, written: 0, skipped: 0, records: records.length, orphans: 0, skippedOrphans: 0 };
      const libraryId = options.zotero.Libraries?.userLibraryID ?? 1;
      const index = await indexOf(libraryId);
      const perItem = new Map<RuntimeItem, MirroredRecord[]>();
      const journalRecords: StoredRecordEnvelope[] = [];

      for (const record of records) {
        // 摘要正文已经写在条目的 abstractNote 字段里（Zotero 自己同步），笔记里再存一份是纯冗余。
        if (record.kind === 'abstract') continue;
        const entry: MirroredRecord = {
          kind: record.kind, key: record.key,
          schemaVersion: record.schemaVersion ?? '1.0.0',
          updatedAt: record.updatedAt ?? now(),
          payload: compactPayload(record.kind, record.payload as Record<string, unknown>),
        };
        // 期刊指标是期刊维度的数据：全部进库级「期刊信息」，不再散落到论文笔记里。
        if (record.kind === 'metrics') { journalRecords.push(record); continue; }
        const hosts = hostsOf(entry, index);
        if (!hosts.length) {
          // 无归属记录（条目已删/被合并，或作品从不在库）不写进笔记：库级只放期刊信息与设置。
          stats.skippedOrphans += 1;
          continue;
        }
        // 同一 DOI 的引文图会匹配到多个条目：只让 itemKey 最小的那个当所有者，避免重复。
        const targets = isSharedRecord(record.kind) ? [ownerOf(hosts)] : hosts;
        for (const host of targets) perItem.set(host, [...(perItem.get(host) ?? []), entry]);
      }

      let processed = 0;
      for (const [item, entries] of perItem) {
        const data = buildNoteData({
          host: { kind: 'item', libraryId: item.libraryID, itemKey: item.key },
          records: entries, writtenAt: now(),
        });
        const result = await mirror.write(item, data, { writtenAt: now() });
        stats.notes += 1;
        if (result.written) stats.written += 1; else stats.skipped += 1;
        // 每条笔记都是一次 saveTx：上千条连着写会把 Zotero 主线程占满、同步指示器长时间常亮，
        // 所以每 20 条让出一次事件循环。
        processed += 1;
        if (processed % 20 === 0) await yieldToEventLoop();
      }

      const library = await this.pushLibrary(libraryId, journalRecords.map(record => ({
        kind: record.kind, key: record.key,
        schemaVersion: record.schemaVersion ?? '1.0.0',
        updatedAt: record.updatedAt ?? now(),
        payload: record.payload as Record<string, unknown>,
      })));
      stats.orphans = journalRecords.length;
      if (library) {
        stats.notes += 1;
        if (library.written) stats.written += 1; else stats.skipped += 1;
      }

      return stats;
      } finally {
        pushing = false;
        if (pushAgain) { pushAgain = false; this.schedule(1000); }
      }
    },

    /**
     * 清理无归属记录（一次性维护动作）。
     *
     * "无归属"= 记录键指向的条目已不存在，或引文记录的 DOI 在库里找不到任何条目。
     * 只删插件自己的记录，不动 Zotero 条目；删除失败会在结果里反映为 0。
     */
    async purgeOrphans() {
      const libraryId = options.zotero.Libraries?.userLibraryID ?? 1;
      const index = await indexOf(libraryId);
      const records = await readRecords();
      const byKind: Record<string, number> = {};
      let removed = 0;
      for (const record of records) {
        if (!isOrphan(record, index)) continue;
        const deleted = await options.backend.deleteRecord(record.kind, record.key);
        if (!deleted) continue;
        removed += 1;
        byKind[record.kind] = (byKind[record.kind] ?? 0) + 1;
      }
      return { removed, byKind };
    },

    /** 库级笔记：孤儿记录 + 设置/界面偏好/词库。 */
    async pushLibrary(libraryId: number, orphanRecords: Array<{ kind: string; key: string; schemaVersion: string; updatedAt: string; payload: Record<string, unknown> }>) {
      const settings = options.settings ? await settingsSnapshot() : null;
      if (!orphanRecords.length && !settings) return null;
      const data = buildNoteData({ host: { kind: 'library', libraryId }, records: orphanRecords, writtenAt: now() });
      const result = await mirror.writeLibrary(libraryId, data, { writtenAt: now(), ...(settings ? { settings: settings.merged } : {}) });
      if (settings) await saveSettingsBase(settings.merged);
      return { written: result.written, noteId: result.noteId };
    },

    /** 把本机设置写进库级笔记（三方合并，冲突时保留本机）。 */
    async pushSettings() {
      const libraryId = options.zotero.Libraries?.userLibraryID ?? 1;
      const settings = await settingsSnapshot();
      if (!settings) return { written: false, conflicts: [] as string[] };
      const result = await mirror.writeLibrary(libraryId, buildNoteData({ host: { kind: 'library', libraryId }, records: [], writtenAt: now() }), {
        writtenAt: now(), settings: settings.merged,
      });
      await saveSettingsBase(settings.merged);
      return { written: result.written, conflicts: settings.conflicts };
    },

    async pullSettings() {
      return pullSettings();
    },

    async pull() {
      const libraryId = options.zotero.Libraries?.userLibraryID ?? 1;
      // 只解码变化过的笔记：上次扫描的版本戳存在偏好里，没变的直接跳过。
      const stamps = await readPullStamps();
      const scanned = await mirror.scanWithStamps(libraryId, stamps);
      await writePullStamps(scanned.stamps);
      const notes = scanned.notes.map(expandNoteData);
      if (!notes.length) {
        // 没有任何笔记变化：不必重算、也不必读本机记录。
        return { notes: 0, applied: 0, kept: 0, conflicts: [], protectedKeys: [] };
      }
      const local = await readRecords();
      const plan = planRestore(notes, local.map(record => ({
        kind: record.kind, key: record.key,
        schemaVersion: record.schemaVersion ?? '1.0.0',
        updatedAt: record.updatedAt ?? '',
        payload: record.payload as Record<string, unknown>,
      } satisfies MirroredRecord)));
      for (const write of plan.writes) {
        await options.backend.putRecord({
          kind: write.kind as StoredRecordEnvelope['kind'],
          key: write.key,
          schemaVersion: write.schemaVersion,
          updatedAt: write.updatedAt,
          payload: write.payload,
        } as StoredRecordEnvelope);
      }
      const settings = await pullSettings();
      return {
        notes: notes.length, applied: plan.writes.length, kept: plan.kept.length,
        conflicts: [...plan.conflicts, ...settings.conflicts.map(key => `settings:${key}`)],
        protectedKeys: plan.protectedKeys,
      };
    },

    schedule(delayMs = 5000, touched) {
      if (!options.enabled()) return;
      if (touched) dirty.set(`${touched.kind}\u0000${touched.key}`, touched);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void this.push().catch(() => undefined);
      }, delayMs);
      (timer as { unref?: () => void }).unref?.();
    },

    /** 条目被彻底删除后调用：延后清理无归属记录（合并/删除会连续触发多次）。 */
    invalidateIndex() {
      invalidateIndex();
    },

    schedulePurge(delayMs = 5000) {
      if (!options.enabled()) return;
      if (purgeTimer) clearTimeout(purgeTimer);
      purgeTimer = setTimeout(() => {
        purgeTimer = null;
        void this.purgeOrphans().catch(() => undefined);
      }, delayMs);
      (purgeTimer as { unref?: () => void }).unref?.();
    },

    async cleanup() {
      let removed = 0;
      for (const libraryId of libraries()) {
        const notes = await mirror.scan(libraryId);
        for (const data of notes) {
          if (data.host.kind === 'library') {
            const found = await mirror.readLibrary(libraryId);
            if (found) { await options.zotero.Items?.trashTx?.(found.note.id); removed += 1; }
            continue;
          }
          if (!data.host.itemKey) continue;
          const item = await options.zotero.Items?.getByLibraryAndKeyAsync(data.host.libraryId, data.host.itemKey);
          if (item) removed += await mirror.remove(item);
        }
      }
      return removed;
    },
  };

  /** 无归属判定：条目键指向的条目不存在，或引文 DOI 在库里没有条目。 */
  function isOrphan(record: StoredRecordEnvelope, index: HostIndex): boolean {
    if (record.kind === 'metrics') return false;
    if (record.kind === 'citations') {
      const doi = normalizeDoi(record.key.split('|')[0]!.replace(/^doi:/, ''));
      return !doi || !(index.byDoi.get(doi)?.length);
    }
    return !index.byItem.has(record.key);
  }

  /** 共享记录只写一份：按 itemKey 排序取第一个，保证多台机器选出同一个所有者。 */
  function ownerOf(hosts: RuntimeItem[]): RuntimeItem {
    let best = hosts[0]!;
    for (const host of hosts) if (host.key < best.key) best = host;
    return best;
  }

  function hostsOf(record: MirroredRecord, index: HostIndex): RuntimeItem[] {    if (record.kind === 'citations') {
      const doi = normalizeDoi(record.key.split('|')[0]!.replace(/^doi:/, ''));
      return doi ? index.byDoi.get(doi) ?? [] : [];
    }
    if (record.kind === 'metrics') {
      const byIssn = index.byJournal.get(record.key) ?? [];
      if (byIssn.length) return byIssn;
      const title = record.key.trim().toLowerCase();
      return index.byJournal.get(title) ?? [];
    }
    const item = index.byItem.get(record.key);
    return item ? [item] : [];
  }
}

export type { NoteData, NoteRecord };
export { NOTE_TITLE };
