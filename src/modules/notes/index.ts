/**
 * 08-notes 模块对外入口。
 *
 * 只依赖 src/contracts 与 src/core：AI 请求走注入的 AiService，写入走注入的 StorageService，
 * 模块自身不访问网络、不访问 Zotero、不读写真实文库。
 */

export { createNotesService, type NotesServiceMethods } from './service.js';
export { createNotesModule, type NotesModuleDeps } from './module.js';

export {
  ABSTRACT_EVIDENCE_ID,
  AUTHOR_KEYWORDS_EVIDENCE_ID,
  CLAIM_GROUNDING_THRESHOLD,
  DEFAULT_NOTE_MAX_OUTPUT_TOKENS,
  FULLTEXT_ONLY_FIELDS,
  NOTES_MODULE_ID,
  NOTE_PROMPT_VERSION,
  NOTE_SCHEMA_NAME,
  NOTE_SCHEMA_VERSION,
  REMARK_FIELD,
  REMARK_MAX_LENGTH,
  type ExtraFieldStore,
  type ExtraFieldWriteRequest,
  type NoteBuildRequest,
  type NoteContentPatch,
  type NoteGenerationPreview,
  type NotePreviewResult,
  type NoteStateRegistry,
  type NoteStateResult,
  type NoteStateSummary,
  type NoteVariantEntry,
  type NotesServiceOptions,
  type RemarkWriteOutcome,
  type RemarkWriteRequest,
  type RemarkWriteResult,
  type RemarkWriteStatus,
} from './types.js';

export { NOTE_SCHEMA, NOTE_SYSTEM_PROMPT, noteCacheKey } from './prompt.js';
export {
  evaluateNoteBudget,
  estimateTokens,
  localStableHash,
  resolveNoteMaterial,
  type BudgetDetail,
  type ResolvedNoteMaterial,
} from './material.js';
export {
  buildRemark,
  hasRemarkLine,
  mergeRemark,
  parseRemark,
  type RemarkAction,
  type RemarkMergeResult,
} from './remark.js';
export {
  applyContentPatch,
  createMemoryNoteRegistry,
  emptyVariantEntry,
  isUserEditedNote,
  itemStateKey,
  preferredVariant,
  sameNote,
  toNoteVariant,
  toUserVariant,
  USER_EDIT_PROMPT_SUFFIX,
} from './variants.js';
export {
  buildNoteFromDraft,
  describeIssues,
  downgradeUngroundedFulltextFields,
  dropUngroundedClaims,
  ensureAbstractOnlyUnknowns,
  findMissingEvidenceIssue,
  findUnsupportedNumbers,
  groundingRatio,
  normalizeForMatch,
  numericTokens,
  readRawNote,
  type NoteMeta,
  type RawNoteDraft,
  type TextClaim,
} from './validate.js';
