import type {
  AliasTable,
  KeywordCandidate,
  KeywordCategory,
  VocabularyEntry,
  VocabularyStore,
} from './types.js';
import { KEYWORD_SOURCE_LABELS } from './types.js';
import { detectLanguage, normalizeTerm } from './text.js';

function cloneEntry(entry: VocabularyEntry): VocabularyEntry {
  return {
    ...entry,
    categories: [...entry.categories],
    aliases: [...entry.aliases],
    sources: [...entry.sources],
  };
}

/** 内存词库：全库全局，跨收藏夹共享；持久化由集成层负责。 */
export function createMemoryVocabularyStore(initial: readonly VocabularyEntry[] = []): VocabularyStore {
  const entries = new Map<string, VocabularyEntry>();
  for (const entry of initial) entries.set(entry.normalized, cloneEntry(entry));

  return {
    get(normalized: string): VocabularyEntry | null {
      const entry = entries.get(normalized);
      return entry ? cloneEntry(entry) : null;
    },
    all(): VocabularyEntry[] {
      return [...entries.values()].map(cloneEntry);
    },
    upsert(entry: VocabularyEntry): void {
      const existing = entries.get(entry.normalized);
      if (!existing) {
        entries.set(entry.normalized, cloneEntry(entry));
        return;
      }
      for (const category of entry.categories) {
        if (!existing.categories.includes(category)) existing.categories.push(category);
      }
      for (const alias of entry.aliases) {
        if (!existing.aliases.includes(alias)) existing.aliases.push(alias);
      }
      for (const source of entry.sources) {
        if (!existing.sources.includes(source)) existing.sources.push(source);
      }
      existing.lastSeenAt = entry.lastSeenAt;
      existing.occurrences += entry.occurrences;
      if (!existing.display) existing.display = entry.display;
      if (existing.language === null) existing.language = entry.language;
    },
    remove(normalized: string): boolean {
      return entries.delete(normalized);
    },
    replaceAll(next: readonly VocabularyEntry[]): void {
      entries.clear();
      for (const entry of next) entries.set(entry.normalized, cloneEntry(entry));
    },
    size(): number {
      return entries.size;
    },
    clear(): void {
      entries.clear();
    },
  };
}

export interface TermResolutionInput {
  term: string;
  /** 原始来源：作者关键词或 AI 推断；命中词库时会被替换为 extracted / alias。 */
  origin: 'author' | 'model';
  category: KeywordCategory;
  evidenceRefs: readonly string[];
  vocabulary: VocabularyStore;
  aliases: AliasTable;
}

/**
 * 归一 → 别名 → 词库命中判定。
 *
 * 命中已有词库时来源写成 `extracted`（精确）或 `alias`（别名表），
 * 未命中时保留原始来源并标记为新词。
 */
export function resolveCandidateTerm(input: TermResolutionInput): KeywordCandidate {
  const term = String(input.term ?? '').trim();
  const normalized = normalizeTerm(term);
  const aliasHit = input.aliases.resolve(normalized);
  const canonical = aliasHit?.canonical ?? normalized;
  const entry = input.vocabulary.get(canonical) ?? (canonical === normalized ? null : input.vocabulary.get(normalized));
  const language = entry?.language ?? detectLanguage(term);

  if (entry) {
    const source = aliasHit ? 'alias' : 'extracted';
    return {
      term,
      normalized: entry.normalized,
      canonicalDisplay: entry.display || term,
      language,
      source,
      category: entry.categories.includes(input.category) ? input.category : entry.categories[0] ?? input.category,
      evidenceRefs: [...input.evidenceRefs],
      isNew: false,
      queuedNewTerm: false,
      defaultSelected: false,
      originLabel: KEYWORD_SOURCE_LABELS[source],
    };
  }

  if (aliasHit) {
    return {
      term,
      normalized: canonical,
      canonicalDisplay: canonical,
      language,
      source: 'alias',
      category: input.category,
      evidenceRefs: [...input.evidenceRefs],
      isNew: false,
      queuedNewTerm: false,
      defaultSelected: false,
      originLabel: KEYWORD_SOURCE_LABELS.alias,
    };
  }

  return {
    term,
    normalized,
    canonicalDisplay: term,
    language,
    source: input.origin,
    category: input.category,
    evidenceRefs: [...input.evidenceRefs],
    isNew: true,
    queuedNewTerm: false,
    defaultSelected: false,
    originLabel: KEYWORD_SOURCE_LABELS[input.origin],
  };
}
