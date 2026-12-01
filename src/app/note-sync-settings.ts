import type { RuntimeZotero } from './runtime.js';
import type { NoteMirror } from './adapters/zotero-note-mirror.js';
import { canonicalJson } from './adapters/zotero-note-mirror.js';
import { mergeSync, type SyncSnapshot } from './cloud-sync-model.js';
import type { SyncLocalData } from './cloud-sync.js';

/**
 * 笔记镜像里的「设置」部分。
 *
 * 从 note-sync.ts 抽出（2026-12-02）：设置快照的合并规则与库级笔记的读写
 * 和记录推送是两件事，混在一个 600 行的文件里既难读也难测。
 *
 * 合并规则（与 0.3.162 起的行为一致）：
 * - 有基线 → 三方合并，双端都改同一项时保留本机并记冲突；
 * - 没有基线（第一次开启 / 新机器）→ **以笔记为准**：本机此时通常只是默认值，
 *   这也是「打开开关就能拿到另一台机器的设置」的预期行为。
 *
 * 已停止同步的设置项（词库 `term:`/`alias:`/`pending`）不写进笔记，
 * 但还原时按本机原值回填，避免还原流程把它们当成"要删除"。
 */

const SETTINGS_BASE_KEY = 'settingsBase';

const DROPPED_SETTING_PREFIXES = ['term:', 'alias:'];

function isDroppedSetting(key: string): boolean {
  return key === 'pending' || DROPPED_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function withoutDroppedSettings(snapshot: SyncSnapshot): SyncSnapshot {
  return Object.fromEntries(Object.entries(snapshot).filter(([key]) => !isDroppedSetting(key)));
}

function onlyDroppedSettings(snapshot: SyncSnapshot): SyncSnapshot {
  return Object.fromEntries(Object.entries(snapshot).filter(([key]) => isDroppedSetting(key)));
}

const stableSnapshot = (value: unknown): string => canonicalJson(value ?? null);

export interface NoteSettingsSyncDeps {
  zotero: RuntimeZotero;
  mirror: NoteMirror;
  /** 设置/界面偏好/词库的快照与应用通道；缺省时设置同步整体降级为 no-op。 */
  settings?: SyncLocalData;
  /** 基线存储（通常是 prefs 里的 noteSync.settingsBase）。 */
  state?: { read(key: string): Promise<unknown>; write(key: string, value: unknown): Promise<void> };
}

export interface NoteSettingsSync {
  /** 本机设置快照 + 与库级笔记合并后的结果；未注入设置通道时为 null。 */
  snapshot(): Promise<{ local: SyncSnapshot; merged: SyncSnapshot; conflicts: string[] } | null>;
  /** 笔记 → 本机（三方合并，保留本机改动）。 */
  pull(): Promise<{ applied: boolean; conflicts: string[] }>;
  /** 把合并后的设置记为基线（写入库级笔记后调用）。 */
  saveBase(merged: SyncSnapshot): Promise<void>;
}

export function createNoteSettingsSync(deps: NoteSettingsSyncDeps): NoteSettingsSync {
  const libraryId = (): number => deps.zotero.Libraries?.userLibraryID ?? 1;

  const readBase = async (): Promise<SyncSnapshot> => {
    if (!deps.state) return {};
    const saved = await deps.state.read(SETTINGS_BASE_KEY);
    return (saved && typeof saved === 'object' ? saved : {}) as SyncSnapshot;
  };

  const saveBase = async (snapshot: SyncSnapshot): Promise<void> => {
    if (!deps.state) return;
    await deps.state.write(SETTINGS_BASE_KEY, snapshot);
  };

  const merge = (
    base: SyncSnapshot,
    local: SyncSnapshot,
    remote: SyncSnapshot,
  ): { data: SyncSnapshot; conflicts: string[] } => {
    if (Object.keys(base).length) return mergeSync(base, local, remote);
    if (Object.keys(remote).length) return { data: remote, conflicts: [] };
    return { data: local, conflicts: [] };
  };

  return {
    async snapshot() {
      if (!deps.settings) return null;
      const local = withoutDroppedSettings((await deps.settings.capture()) as SyncSnapshot);
      const existing = await deps.mirror.readLibrary(libraryId());
      const remote = withoutDroppedSettings((existing?.data.settings ?? {}) as SyncSnapshot);
      const base = withoutDroppedSettings(await readBase());
      const merged = merge(base, local, remote);
      return { local, merged: withoutDroppedSettings(merged.data), conflicts: merged.conflicts };
    },

    async pull() {
      if (!deps.settings) return { applied: false, conflicts: [] };
      const existing = await deps.mirror.readLibrary(libraryId());
      const remote = existing?.data.settings ? withoutDroppedSettings(existing.data.settings as SyncSnapshot) : null;
      if (!remote) return { applied: false, conflicts: [] };
      const current = (await deps.settings.capture()) as SyncSnapshot;
      const local = withoutDroppedSettings(current);
      const base = withoutDroppedSettings(await readBase());
      const merged = merge(base, local, remote);
      // 停止同步的项按本机原值回填，避免还原流程把它们当成"要删除"。
      const target = { ...withoutDroppedSettings(merged.data), ...onlyDroppedSettings(current) };
      if (stableSnapshot(target) !== stableSnapshot(current)) {
        await deps.settings.apply(target, current);
      }
      await saveBase(withoutDroppedSettings(merged.data));
      return { applied: true, conflicts: merged.conflicts };
    },

    saveBase,
  };
}
