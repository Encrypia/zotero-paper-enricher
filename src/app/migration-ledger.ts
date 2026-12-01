import type { JobContext } from '../contracts/jobs.js';
import type { ProviderResult } from '../contracts/results.js';
import type { StateMarkerStore } from '../contracts/storage.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from './adapters/prefs.js';

/**
 * 一次性迁移台账。
 *
 * 背景（见 docs/implicit-state-machines-review.md 第 5.4 节）：项目里有若干
 * “只做一次”的启动迁移，各自用一个 prefs 布尔表示是否完成，例如
 * `keywordIndexPurged`、`noteSync.legacyStateCleared`、`noteSync.orphansPurged`。
 * 它们的问题不是实现错，而是**没有统一登记**：
 *
 * - 失败重试条件各写一遍，无法回答“哪些迁移做过、哪些试过但失败了”；
 * - 新迁移只能再造一个布尔，排障时要在 composition 里逐个 grep；
 * - 没有“尝试时间”，无法判断某个迁移是不是一直失败。
 *
 * 台账把状态集中成 `{ applied, attempted }`。成功记为 `applied`，
 * 每次尝试（含失败）记 `attempted`；失败不写 `applied`，下次启动自然重试。
 *
 * 存储有两种后端（v1.7.0 起优先用后者）：
 *
 * - `createPrefLedgerStore`：prefs 里的单条 JSON，旧版本兼容与降级路径；
 * - `createStorageLedgerStore`：storage 的 `state` 标记记录，按
 *   `applied:<id>` / `attempted:<id>` 一条一个 key，可随插件数据跨设备同步。
 *
 * 为什么用「key 存在性 + 记录 updatedAt」而不是一个整体 JSON 载荷：
 * 云同步按 key 做三路合并；整体 JSON 在两端同时写时会互相覆盖，
 * 而每个迁移独立成 key 时，两端新增的迁移会自然合并（并集）。
 */

export const MIGRATION_LEDGER_KEY = 'migrations.ledgerV1';

export type LedgerEntryKind = 'applied' | 'attempted';

export interface MigrationLedgerSnapshot {
  version: 1;
  /** 迁移 id → 完成时间（ISO 8601）。 */
  applied: Record<string, string>;
  /** 迁移 id → 最近一次尝试时间（含失败），用于诊断“试过但没成功”。 */
  attempted: Record<string, string>;
}

/** 台账持久化后端：能整体读出、能按条写入/删除。 */
export interface MigrationLedgerStore {
  load(): Promise<{ applied: Record<string, string>; attempted: Record<string, string> }>;
  put(kind: LedgerEntryKind, id: string, at: string): Promise<void>;
  remove(kind: LedgerEntryKind, id: string): Promise<void>;
}

const MARKER_PREFIX: Readonly<Record<LedgerEntryKind, string>> = {
  applied: 'applied:',
  attempted: 'attempted:',
};

function emptySnapshot(): MigrationLedgerSnapshot {
  return { version: 1, applied: {}, attempted: {} };
}

function normalizeEntries(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  const entries: Record<string, string> = {};
  for (const [key, at] of Object.entries(value as Record<string, unknown>)) {
    // 只接受“id → ISO 时间”的字符串条目；其余条目丢弃，避免脏数据扩散。
    if (!key.trim() || typeof at !== 'string' || !at.trim()) continue;
    entries[key] = at;
  }
  return entries;
}

/** 外部数据（prefs / 导入 JSON）必须先规整；版本不符按空台账处理。 */
export function normalizeLedgerSnapshot(value: unknown): MigrationLedgerSnapshot {
  if (!value || typeof value !== 'object') return emptySnapshot();
  const candidate = value as Partial<MigrationLedgerSnapshot>;
  if (candidate.version !== 1) return emptySnapshot();
  return {
    version: 1,
    applied: normalizeEntries(candidate.applied),
    attempted: normalizeEntries(candidate.attempted),
  };
}

/** prefs 后端：整份 JSON 读写（旧版本兼容与降级路径）。 */
export function createPrefLedgerStore(prefs: PrefAccess): MigrationLedgerStore {
  const read = (): MigrationLedgerSnapshot => normalizeLedgerSnapshot(readJsonPref<unknown>(prefs, MIGRATION_LEDGER_KEY, null));
  return {
    async load() {
      const snapshot = read();
      return { applied: { ...snapshot.applied }, attempted: { ...snapshot.attempted } };
    },
    async put(kind, id, at) {
      const snapshot = read();
      snapshot[kind][id] = at;
      writeJsonPref(prefs, MIGRATION_LEDGER_KEY, snapshot);
    },
    async remove(kind, id) {
      const snapshot = read();
      if (snapshot[kind][id] === undefined) return;
      delete snapshot[kind][id];
      writeJsonPref(prefs, MIGRATION_LEDGER_KEY, snapshot);
    },
  };
}

function requireValue<T>(result: ProviderResult<T>, label: string): T {
  if ((result.status !== 'success' && result.status !== 'partial') || result.value === null) {
    throw new Error(result.error?.message ?? `${label}失败`);
  }
  return result.value;
}

/**
 * storage 后端（v1.7.0）：用 `state` 标记记录承载，每个迁移两个 key。
 *
 * 读取失败会抛错而不是静默当成空台账：静默空台账会让已完成的迁移重跑
 * （例如重新全量推送笔记）。调用方可在启动路径里捕获并降级。
 */
export function createStorageLedgerStore(options: {
  state: StateMarkerStore;
  createContext: () => JobContext;
}): MigrationLedgerStore {
  return {
    async load() {
      const markers = requireValue(await options.state.listMarkers(options.createContext()), '读取状态标记');
      const applied: Record<string, string> = {};
      const attempted: Record<string, string> = {};
      for (const marker of markers) {
        for (const kind of ['applied', 'attempted'] as const) {
          const prefix = MARKER_PREFIX[kind];
          if (!marker.key.startsWith(prefix)) continue;
          const id = marker.key.slice(prefix.length);
          if (!id) continue;
          (kind === 'applied' ? applied : attempted)[id] = marker.updatedAt;
        }
      }
      return { applied, attempted };
    },
    async put(kind, id, _at) {
      // 时间由记录自身的 updatedAt 表达，跨设备合并时不会产生载荷冲突。
      const outcome = requireValue(
        await options.state.writeMarker(`${MARKER_PREFIX[kind]}${id}`, options.createContext()),
        '写入状态标记',
      );
      if (outcome.status !== 'written') throw new Error(outcome.reason ?? '状态标记写入未生效');
    },
    async remove(kind, id) {
      const outcome = requireValue(
        await options.state.removeMarker(`${MARKER_PREFIX[kind]}${id}`, options.createContext()),
        '删除状态标记',
      );
      // skipped 表示标记本来就不存在，对清理是成功。
      if (outcome.status !== 'written' && outcome.status !== 'skipped') {
        throw new Error(outcome.reason ?? '状态标记删除未生效');
      }
    },
  };
}

export interface MigrationLedger {
  /** 是否已完成。 */
  applied(id: string): Promise<boolean>;
  /** 最近一次尝试（成功或失败）的 ISO 时间；从未尝试为 null。 */
  lastAttempt(id: string): Promise<string | null>;
  /** 直接标记完成；用于采纳旧的 prefs 标记（避免重复执行）。 */
  markApplied(id: string): Promise<void>;
  /**
   * 幂等执行：已完成则跳过并返回 false。
   * 失败时只记 `attempted`、不记 `applied`，异常照常抛出，下次可重试。
   */
  runOnce(id: string, action: () => Promise<void> | void): Promise<boolean>;
  /**
   * 清理早于 cutoff 的 `attempted` 标记（`applied` 永久保留）。
   *
   * 为什么需要：`attempted` 只用于诊断“试过但没成功”，量级等于迁移数；
   * 长期不清理会一直膨胀，storage 标记还会参与云同步。保留期由调用方给出。
   */
  pruneAttemptedBefore(cutoffIso: string): Promise<number>;
  /** 只读快照，供诊断日志与界面展示。 */
  snapshot(): Promise<MigrationLedgerSnapshot>;
}

export function createMigrationLedger(options: {
  store: MigrationLedgerStore;
  now?: () => string;
}): MigrationLedger {
  const now = options.now ?? (() => new Date().toISOString());
  let state: MigrationLedgerSnapshot | null = null;
  let loading: Promise<MigrationLedgerSnapshot> | null = null;

  const load = async (): Promise<MigrationLedgerSnapshot> => {
    if (state) return state;
    if (!loading) {
      loading = Promise.resolve()
        .then(() => options.store.load())
        .then((entries) => {
          state = { version: 1, applied: { ...entries.applied }, attempted: { ...entries.attempted } };
          return state;
        })
        .finally(() => {
          loading = null;
        });
    }
    return loading;
  };

  return {
    async applied(id) {
      const current = await load();
      return current.applied[id] !== undefined;
    },
    async lastAttempt(id) {
      const current = await load();
      return current.attempted[id] ?? null;
    },
    async markApplied(id) {
      const current = await load();
      const at = now();
      current.applied[id] = at;
      await options.store.put('applied', id, at);
    },
    async runOnce(id, action) {
      const current = await load();
      if (current.applied[id] !== undefined) return false;
      const attemptedAt = now();
      // 先落盘“尝试过”，这样即使进程中途崩溃也能看到失败线索。
      current.attempted[id] = attemptedAt;
      await options.store.put('attempted', id, attemptedAt);
      await action();
      const appliedAt = now();
      current.applied[id] = appliedAt;
      await options.store.put('applied', id, appliedAt);
      return true;
    },
    async pruneAttemptedBefore(cutoffIso) {
      const current = await load();
      const cutoff = Date.parse(cutoffIso);
      if (!Number.isFinite(cutoff)) throw new TypeError('迁移尝试清理时间无效');
      const stale = Object.entries(current.attempted)
        .filter(([, at]) => {
          const parsed = Date.parse(at);
          return Number.isFinite(parsed) && parsed < cutoff;
        })
        .map(([id]) => id);
      let removed = 0;
      for (const id of stale) {
        try {
          await options.store.remove('attempted', id);
        } catch {
          // 删除失败就保留，下次启动再试；不影响启动路径。
          continue;
        }
        delete current.attempted[id];
        removed += 1;
      }
      return removed;
    },
    async snapshot() {
      const current = await load();
      return { version: 1, applied: { ...current.applied }, attempted: { ...current.attempted } };
    },
  };
}
