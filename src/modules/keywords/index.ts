export { createKeywordsService, type KeywordsServiceDeps } from './service.js';

export {
  KEYWORDS_AI_SCHEMA,
  KEYWORDS_AI_SCHEMA_NAME,
  KEYWORDS_ABSTRACT_MATERIAL_ID,
  KEYWORDS_MAX_AI_TERMS,
  KEYWORDS_MAX_INPUT_CHARACTERS,
  KEYWORDS_MAX_TERM_LENGTH,
  KEYWORDS_PROMPT_VERSION,
  KEYWORDS_SYSTEM_PROMPT,
  aiCacheKey,
  buildKeywordAiRequest,
  parseKeywordAiValue,
  type AiKeywordTerm,
} from './ai.js';

export { createAliasTable, type AliasTableBuild } from './alias.js';
export { AUTHOR_EXTRA_FIELD, collectAuthorKeywords, parseExtraKeywords } from './author.js';
export { createMemoryKeywordIndexStore, isIndexStale } from './index-store.js';
export { createNewTermCollector } from './new-terms.js';
export { applyTagRemoval, indexContainsTag, tagMatchesEntry, type TagRemovalApplication } from './removal.js';
export {
  SOURCE_PRIORITY,
  clampReaderTagLimit,
  enforceKeywordLimit,
  markDefaultSelection,
  orderCandidates,
  selectReaderTags,
  type LimitEnforcement,
} from './review.js';
export {
  PLUGIN_TAG_PREFIX,
  countOccurrences,
  countTermMatches,
  detectLanguage,
  isPluginTag,
  normalizeTerm,
  splitKeywordList,
  stripPluginTagPrefix,
  uniqueByNormalized,
} from './text.js';
export { createMemoryVocabularyStore, resolveCandidateTerm, type TermResolutionInput } from './vocabulary.js';
export {
  DEFAULT_KEYWORD_SETTINGS,
  KEYWORD_CATEGORIES,
  KEYWORDS_SCHEMA_VERSION,
  KEYWORD_SOURCE_LABELS,
  isKeywordCategory,
  normalizeKeywordSettings,
  type AliasEntry,
  type AliasIssue,
  type AliasTable,
  type AliasTableInput,
  type AliasTableReport,
  type AuthorKeywordCollection,
  type AuthorKeywordInput,
  type CandidateRequest,
  type EmbeddingMaterial,
  type EmbeddingStatus,
  type KeywordCandidate,
  type KeywordCandidateInput,
  type KeywordCategory,
  type KeywordConfirmOutcome,
  type KeywordConfirmRequest,
  type KeywordIndexStore,
  type KeywordProposal,
  type KeywordProposalBatch,
  type KeywordRejection,
  type KeywordSelection,
  type KeywordSettings,
  type KeywordsServiceMethods,
  type NewTermAddInput,
  type NewTermAddResult,
  type NewTermCollector,
  type NewTermEntry,
  type StoredKeywordIndex,
  type TagRemovalOutcome,
  type TagRemovalPreview,
  type TagRemovalRollback,
  type TagRemovalSnapshot,
  type VocabularyEntry,
  type VocabularyStore,
} from './types.js';
