import { createKeywordIndex, type KeywordIndex, type KeywordTerm } from '../contracts/keywords.js';
import type { KeywordStore } from '../contracts/storage.js';
import { createProvenance } from '../contracts/provenance.js';
import type { JobContext } from '../contracts/jobs.js';
import { termKey, MAX_AI_TAGS, type TermLibrary } from '../ui/terms.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from './adapters/prefs.js';

const GROUPS = ['topics', 'methods', 'tasks', 'objects', 'datasets', 'metrics', 'conclusions'] as const;
export const TERM_ALIASES_KEY = 'keywords.aliases';
export function createTermLibrary(store: KeywordStore | undefined, prefs: PrefAccess, onAliases?: (aliases: Array<{ alias: string; canonical: string }>) => void): TermLibrary & { withExclusive<T>(operation: () => Promise<T>): Promise<T> } {
  const aliases = () => readJsonPref<Array<{ alias: string; canonical: string }>>(prefs, TERM_ALIASES_KEY, []);
  const resolve = (value: string) => {
    let key = termKey(value); const seen = new Set<string>(); const table = aliases();
    while (!seen.has(key)) { seen.add(key); const next = table.find(pair => termKey(pair.alias) === key); if (!next) break; key = termKey(next.canonical); }
    return key;
  };
  async function read(ctx: JobContext): Promise<KeywordIndex> {
    if (!store) throw new Error('词表存储未接线');
    const result = await store.readVocabulary(ctx);
    if (result.error) throw new Error(result.error.message);
    return result.value ?? createKeywordIndex({ provenance: createProvenance({ provider: 'term-library', fetchedAt: ctx.now(), method: 'user-confirmed-vocabulary' }) });
  }
  async function write(index: KeywordIndex, ctx: JobContext) {
    index.builtAt = ctx.now(); index.provenance = createProvenance({ provider: 'term-library', fetchedAt: ctx.now(), method: 'user-confirmed-vocabulary' });
    const saved = await store!.writeVocabulary(index, ctx);
    if (!saved.value || !['written', 'skipped'].includes(saved.value.status)) throw new Error(saved.error?.message ?? saved.value?.reason ?? '词表保存失败');
  }
  const newTerm = (term: string): KeywordTerm => ({ term: term.trim(), normalized: termKey(term), source: 'extracted', language: null, evidenceRefs: [] });
  let queue: Promise<unknown> = Promise.resolve();
  const mutate = (operation: () => Promise<void>): Promise<void> => {
    const next = queue.then(operation); queue = next.catch(() => undefined); return next;
  };
  const api: TermLibrary = {
    async list(ctx) {
      await queue; const index = await read(ctx); const terms = new Map<string, string>();
      for (const group of GROUPS) for (const entry of index[group]) terms.set(termKey(entry.term), entry.term);
      return [...terms].map(([key, term]) => ({ term, aliases: aliases().filter(pair => resolve(pair.canonical) === key).map(pair => pair.alias) }));
    },
    add(term, ctx) { return mutate(async () => {
      if (!termKey(term)) throw new Error('词条不能为空');
      const index = await read(ctx); const key = resolve(term);
      if (!GROUPS.some(group => index[group].some(entry => termKey(entry.term) === key))) index.topics.push(newTerm(term));
      await write(index, ctx);
    }); },
    remove(term, ctx) { return mutate(async () => {
      const index = await read(ctx); const key = termKey(term);
      for (const group of GROUPS) index[group] = index[group].filter(entry => termKey(entry.term) !== key);
      await write(index, ctx);
      const next = aliases().filter(pair => termKey(pair.alias) !== key && resolve(pair.canonical) !== key);
      writeJsonPref(prefs, TERM_ALIASES_KEY, next); onAliases?.(next);
    }); },
    merge(from, target, ctx) { return mutate(async () => {
      if (!termKey(from) || !termKey(target)) throw new Error('合并来源和目标不能为空');
      const index = await read(ctx); const oldKey = resolve(from); const targetKey = resolve(target);
      if (oldKey === targetKey) {
        for (const group of GROUPS) index[group] = index[group].map(entry => termKey(entry.term) === oldKey ? { ...entry, term: target.trim() } : entry);
        await write(index, ctx); return;
      }
      const existing = GROUPS.flatMap(group => index[group]).find(entry => termKey(entry.term) === targetKey);
      const display = existing?.term ?? target.trim();
      for (const group of GROUPS) index[group] = index[group].filter(entry => termKey(entry.term) !== oldKey || oldKey === targetKey);
      if (!GROUPS.some(group => index[group].some(entry => termKey(entry.term) === targetKey))) index.topics.push(newTerm(display));
      await write(index, ctx);
      const next = aliases().map(pair => ({ alias: pair.alias, canonical: resolve(pair.canonical) === oldKey ? display : pair.canonical })).filter(pair => termKey(pair.alias) !== targetKey);
      if (termKey(from) !== targetKey) next.push({ alias: from.trim(), canonical: display });
      const unique = [...new Map(next.map(pair => [termKey(pair.alias), pair])).values()];
      writeJsonPref(prefs, TERM_ALIASES_KEY, unique); onAliases?.(unique);
    }); },
    async canonicalize(index, ctx) {
      const vocabulary = new Map((await api.list(ctx)).map(entry => [termKey(entry.term), entry.term]));
      const result = { ...index }; const seen = new Set<string>();
      for (const group of GROUPS) result[group] = index[group].flatMap(entry => {
        const key = resolve(entry.term); if (seen.has(key) || seen.size >= MAX_AI_TAGS) return []; seen.add(key);
        return [{ ...entry, normalized: key, term: vocabulary.get(key) ?? entry.term }];
      });
      return result;
    },
    pending: () => readJsonPref<string[]>(prefs, 'keywords.pendingTerms', []),
    savePending(terms) { writeJsonPref(prefs, 'keywords.pendingTerms', [...new Map(terms.filter(term => termKey(term)).map(term => [termKey(term), term.trim()])).values()].slice(0, 500)); },
  };
  return Object.assign(api, {
    // Integration-only lock: cloud restore shares the same queue as add/remove/merge.
    withExclusive<T>(operation: () => Promise<T>): Promise<T> {
      const next = queue.then(operation); queue = next.catch(() => undefined); return next;
    },
  });
}
