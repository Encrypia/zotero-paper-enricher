import type { SettingsStore } from '../contracts/settings.js';
import type { KeywordStore } from '../contracts/storage.js';
import type { JobContext } from '../contracts/jobs.js';
import { createKeywordIndex, type KeywordTerm } from '../contracts/keywords.js';
import { createProvenance } from '../contracts/provenance.js';
import { DEFAULT_UI_PREFERENCES, type UiPreferenceStore } from '../ui/settings-state.js';
import { termKey } from '../ui/terms.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from './adapters/prefs.js';
import { SYNC_MODULES, TERM_GROUPS, safeModule, safeUi, stable, uiFromSnapshot, validateSnapshot, type SyncSnapshot } from './cloud-sync-model.js';
import type { SyncLocalData } from './cloud-sync.js';

export function createCloudSyncData(options: {
  prefs: PrefAccess; settings: SettingsStore; preferences: UiPreferenceStore; keywords: KeywordStore;
  context(): JobContext; onApplied(): void;
  exclusive?<T>(operation: () => Promise<T>): Promise<T>;
}): SyncLocalData {
  const { prefs, settings, preferences, keywords } = options;
  const capture = async (): Promise<SyncSnapshot> => {
    const data: SyncSnapshot = Object.create(null) as SyncSnapshot;
    const ui = await preferences.read();
    for (const key of Object.keys(DEFAULT_UI_PREFERENCES)) data[`ui:${key}`] = safeUi(key, ui[key as keyof typeof ui]);
    for (const id of SYNC_MODULES) { const saved = await settings.readModule(id); if (saved) data[`module:${id}`] = safeModule(saved, id); }
    const result = await keywords.readVocabulary(options.context());
    if (result.error) throw new Error('本机词库读取失败，已停止同步');
    if (result.value) for (const group of TERM_GROUPS) for (const term of result.value[group]) {
      const key = `term:${encodeURIComponent(termKey(term.term))}`;
      const previous = data[key] as { term: string; groups: string[] } | undefined;
      data[key] = { term: previous?.term ?? term.term, groups: [...new Set([...(previous?.groups ?? []), group])].sort() };
    }
    for (const alias of readJsonPref<Array<{ alias: string; canonical: string }>>(prefs, 'keywords.aliases', [])) data[`alias:${encodeURIComponent(termKey(alias.alias))}`] = alias;
    data.pending = readJsonPref<string[]>(prefs, 'keywords.pendingTerms', []);
    return validateSnapshot(data);
  };
  const exclusive = options.exclusive ?? (<T>(operation: () => Promise<T>) => operation());
  return {
    capture: () => exclusive(capture),
    apply: (input, expected) => exclusive(async () => {
      const data = validateSnapshot(input);
      if (stable(await capture()) !== stable(expected)) throw new Error('本机内容已改变，已停止恢复，请重新同步');
      const context = options.context();
      const existing = await keywords.readVocabulary(context);
      if (existing.error) throw new Error('本机词库读取失败');
      const index = createKeywordIndex({ provenance: createProvenance({ provider: 'cloud-sync', fetchedAt: context.now(), method: 'webdav-vocabulary-sync' }) });
      for (const [key, entry] of Object.entries(data)) if (key.startsWith('term:')) {
        const term = entry as { term: string; groups: Array<typeof TERM_GROUPS[number]> };
        for (const group of term.groups) {
          const prior = existing.value?.[group].find(row => termKey(row.term) === termKey(term.term));
          const next: KeywordTerm = prior ? { ...prior, term: term.term } : { term: term.term, normalized: termKey(term.term), source: 'extracted', language: null, evidenceRefs: [] };
          index[group].push(next);
        }
      }
      // Write via the existing storage boundary, never replace store.json or item indexes.
      const subset = (snapshot: SyncSnapshot, prefix: string) => Object.fromEntries(Object.entries(snapshot).filter(([key]) => key.startsWith(prefix)));
      if (stable(subset(data, 'term:')) !== stable(subset(expected, 'term:'))) {
        const written = await keywords.writeVocabulary(index, context);
        if (written.error || !written.value || !['written','skipped'].includes(written.value.status)) throw new Error('词库恢复失败；已保留本机同步前备份');
      }
      const localUi = await preferences.read();
      const uiSnapshot = Object.fromEntries(Object.keys(DEFAULT_UI_PREFERENCES).map(key => [`ui:${key}`, safeUi(key, localUi[key as keyof typeof localUi])]));
      if (stable(uiSnapshot) !== stable(subset(expected, 'ui:'))) throw new Error('恢复期间本机设置已改变，已保留修改，请重新同步');
      await preferences.write(uiFromSnapshot(data, localUi));
      // Avoid first-open Top defaults being imported after a cloud restore, including an intentionally empty list.
      prefs.set('top.defaultImported', true);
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
      const currentAliases = Object.fromEntries(readJsonPref<Array<{ alias: string; canonical: string }>>(prefs, 'keywords.aliases', []).map(alias => [`alias:${encodeURIComponent(termKey(alias.alias))}`, alias]));
      if (stable(currentAliases) !== stable(subset(expected, 'alias:')) || stable(readJsonPref(prefs, 'keywords.pendingTerms', [])) !== stable(expected.pending ?? [])) throw new Error('恢复期间词条别名或待处理新词已改变，已保留修改，请重新同步');
      writeJsonPref(prefs, 'keywords.aliases', Object.entries(data).filter(([key]) => key.startsWith('alias:')).map(([, entry]) => entry));
      writeJsonPref(prefs, 'keywords.pendingTerms', data.pending ?? []);
      options.onApplied();
    }),
  };
}
