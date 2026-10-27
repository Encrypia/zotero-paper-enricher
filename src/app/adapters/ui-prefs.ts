import { mergePreferences, type UiPreferences, type UiPreferenceStore } from '../../ui/settings-state.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from './prefs.js';

/** 界面偏好的 prefs 键；整体一个 JSON，避免逐项键名漂移。 */
export const UI_PREFERENCES_KEY = 'ui.preferences';
export const KNOWN_JOURNALS_KEY = 'journals.knownTitles';

/**
 * `UiPreferenceStore` 的 prefs 实现。
 *
 * 只保存界面偏好（Top 名单、别名表、容器容量、推荐批次、AI 配置引用等）；
 * 永不写入密钥本体——`aiConfig.credentialRef` 只是安全存储中的引用。
 */
export function createPrefsUiPreferenceStore(prefs: PrefAccess): UiPreferenceStore {
  return {
    async read(): Promise<UiPreferences> {
      const stored = readJsonPref<Partial<UiPreferences> | null>(prefs, UI_PREFERENCES_KEY, null);
      return mergePreferences(stored ?? {});
    },
    async write(preferences: UiPreferences): Promise<void> {
      const safe = mergePreferences(preferences);
      writeJsonPref(prefs, UI_PREFERENCES_KEY, { ...safe, aiConfig: { ...safe.aiConfig, credentialRef: safe.aiConfig.credentialRef } });
      const known = readJsonPref<string[]>(prefs, KNOWN_JOURNALS_KEY, []);
      const names = new Map(known.map(title => [title.trim().toLowerCase(), title.trim()]));
      for (const title of safe.topJournalList) if (title.trim() && !names.has(title.trim().toLowerCase())) names.set(title.trim().toLowerCase(), title.trim());
      writeJsonPref(prefs, KNOWN_JOURNALS_KEY, [...names.values()]);
    },
  };
}
