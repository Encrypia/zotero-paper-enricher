import { createKeywordIndex, type KeywordIndex } from '../../contracts/keywords.js';
import { KEYWORD_CATEGORIES, type KeywordCategory, type StoredKeywordIndex, type VocabularyEntry } from './types.js';
import { normalizeTerm, stripPluginTagPrefix } from './text.js';

/** 词库术语是否对应用户要剔除的标签（含 `pe/` 前缀写法与已登记别名）。 */
export function tagMatchesEntry(tag: string, entry: VocabularyEntry): boolean {
  const full = normalizeTerm(tag);
  const bare = normalizeTerm(stripPluginTagPrefix(tag));
  return (
    entry.normalized === bare ||
    entry.normalized === full ||
    entry.aliases.includes(bare) ||
    normalizeTerm(entry.display) === bare
  );
}

export function indexContainsTag(index: KeywordIndex, tag: string): boolean {
  const full = normalizeTerm(tag);
  const bare = normalizeTerm(stripPluginTagPrefix(tag));
  return KEYWORD_CATEGORIES.some((category) =>
    index[category].some((term) => term.normalized === bare || term.normalized === full),
  );
}

function withoutTag(index: KeywordIndex, tag: string): { index: KeywordIndex; changed: boolean } {
  const full = normalizeTerm(tag);
  const bare = normalizeTerm(stripPluginTagPrefix(tag));
  const groups = {} as Record<KeywordCategory, KeywordIndex[KeywordCategory]>;
  let changed = false;
  for (const category of KEYWORD_CATEGORIES) {
    const kept = index[category].filter((term) => term.normalized !== bare && term.normalized !== full);
    if (kept.length !== index[category].length) changed = true;
    groups[category] = kept;
  }
  if (!changed) return { index, changed: false };
  return {
    index: createKeywordIndex({
      ...groups,
      schemaVersion: index.schemaVersion,
      taxonomyVersion: index.taxonomyVersion,
      builtAt: index.builtAt,
      materialHash: index.materialHash,
      provenance: index.provenance,
    }),
    changed: true,
  };
}

export interface TagRemovalApplication {
  vocabulary: VocabularyEntry[];
  indexes: StoredKeywordIndex[];
  removedVocabularyTerms: string[];
  updatedIndexItems: number;
}

/**
 * 剔除标签在插件侧的影响：删除词库术语，并从所有索引里去掉该术语。
 * 只处理这一个标签，其他标签（含用户标签）不受影响。
 */
export function applyTagRemoval(
  vocabulary: readonly VocabularyEntry[],
  indexes: readonly StoredKeywordIndex[],
  tag: string,
): TagRemovalApplication {
  const removed = vocabulary.filter((entry) => tagMatchesEntry(tag, entry));
  const kept = vocabulary.filter((entry) => !tagMatchesEntry(tag, entry));
  let updatedIndexItems = 0;
  const nextIndexes = indexes
    .map((record) => {
      const result = withoutTag(record.index, tag);
      if (result.changed) updatedIndexItems += 1;
      return { ...record, index: result.index, collections: [...record.collections] };
    })
    .filter((record) => KEYWORD_CATEGORIES.some((category) => record.index[category].length > 0));
  return {
    vocabulary: kept,
    indexes: nextIndexes,
    removedVocabularyTerms: removed.map((entry) => entry.display),
    updatedIndexItems,
  };
}
