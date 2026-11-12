import type { SettingsStore } from '../contracts/settings.js';
import type { JobContext } from '../contracts/jobs.js';
import { DEFAULT_UI_PREFERENCES, type UiPreferenceStore } from '../ui/settings-state.js';
import { SYNC_MODULES, safeModule, safeUi, stable, uiFromSnapshot, validateSnapshot, type SyncSnapshot } from './cloud-sync-model.js';
import type { SyncLocalData } from './cloud-sync.js';

/**
 * 设置与界面偏好的云同步数据。
 *
 * 关键词词库已于 0.4.24 移除（只保留 OpenAlex/EuropePMC 的作者关键词），
 * 所以这里只剩「模块设置 + 界面偏好」两部分；旧云端快照里遗留的
 * `term:` / `alias:` / `pending` 键在 `validateSnapshot` 里被丢弃。
 */
export function createCloudSyncData(options: {
  settings: SettingsStore; preferences: UiPreferenceStore;
  context(): JobContext; onApplied(): void;
  exclusive?<T>(operation: () => Promise<T>): Promise<T>;
}): SyncLocalData {
  const { settings, preferences } = options;
  const capture = async (): Promise<SyncSnapshot> => {
    const data: SyncSnapshot = Object.create(null) as SyncSnapshot;
    const ui = await preferences.read();
    for (const key of Object.keys(DEFAULT_UI_PREFERENCES)) data[`ui:${key}`] = safeUi(key, ui[key as keyof typeof ui]);
    for (const id of SYNC_MODULES) { const saved = await settings.readModule(id); if (saved) data[`module:${id}`] = safeModule(saved, id); }
    return validateSnapshot(data);
  };
  const exclusive = options.exclusive ?? (<T>(operation: () => Promise<T>) => operation());
  return {
    capture: () => exclusive(capture),
    apply: (input, expected) => exclusive(async () => {
      const data = validateSnapshot(input);
      if (stable(await capture()) !== stable(expected)) throw new Error('本机内容已改变，已停止恢复，请重新同步');
      const context = options.context();
      const subset = (snapshot: SyncSnapshot, prefix: string) => Object.fromEntries(Object.entries(snapshot).filter(([key]) => key.startsWith(prefix)));
      const localUi = await preferences.read();
      const uiSnapshot = Object.fromEntries(Object.keys(DEFAULT_UI_PREFERENCES).map(key => [`ui:${key}`, safeUi(key, localUi[key as keyof typeof localUi])]));
      if (stable(uiSnapshot) !== stable(subset(expected, 'ui:'))) throw new Error('恢复期间本机设置已改变，已保留修改，请重新同步');
      await preferences.write(uiFromSnapshot(data, localUi));
      for (const id of SYNC_MODULES) {
        const incoming = data[`module:${id}`];
        const previous = await settings.readModule(id);
        if (stable(previous ? safeModule(previous, id) : undefined) !== stable(expected[`module:${id}`])) throw new Error('恢复期间模块设置已改变，已保留修改，请重新同步');
        if (stable(incoming) === stable(expected[`module:${id}`])) continue;
        if (!incoming) { await settings.resetModule(id); continue; }
        const next = safeModule(incoming, id);
        for (const field of next.fields) for (const provider of field.providers) provider.credentialRef = previous?.fields.find(old => old.field === field.field)?.providers.find(old => old.id === provider.id)?.credentialRef ?? null;
        next.updatedAt = context.now();
        await settings.writeModule(next);
      }
      options.onApplied();
    }),
  };
}
