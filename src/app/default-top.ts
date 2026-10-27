import type { UiPreferenceStore } from '../ui/settings-state.js';
import type { PrefAccess } from './adapters/prefs.js';
import { mergeTopJournals, type BuiltinTopList } from './top-lists.js';

/** 首次打开 Top 设置时导入默认名单；标记后尊重用户后续清空或删改。 */
export async function importDefaultTopList(prefs: PrefAccess, store: UiPreferenceStore, lists: readonly BuiltinTopList[]): Promise<number> {
  if (prefs.get('top.defaultImported') === true || !lists.length) return 0;
  const current = await store.read();
  const merged = mergeTopJournals(current.topJournalList, lists[0]!.journals);
  await store.write({ ...current, topJournalList: merged });
  prefs.set('top.defaultImported', true);
  return merged.length - current.topJournalList.length;
}
