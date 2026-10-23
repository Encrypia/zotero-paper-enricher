import type { AiConfirmation } from '../../contracts/ai.js';
import type { CollectionRef, ItemRef, WorkIdentity } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import {
  DEFAULT_KEYWORDS_PER_ITEM,
  DEFAULT_NEW_TERM_CAPACITY,
  DEFAULT_READER_TAG_COUNT,
  DEFAULT_WRITE_ZOTERO_TAGS,
  MAX_READER_TAGS,
  type KeywordIndex,
  type KeywordQuery,
  type KeywordSource,
  type KeywordTerm,
} from '../../contracts/keywords.js';
import type { PaperMaterial } from '../../contracts/material.js';
import type { ProviderResult } from '../../contracts/results.js';
import type { KeywordsService } from '../../contracts/services.js';
import type { TagRemovalPlan, WriteOutcome } from '../../contracts/storage.js';

/** 本模块索引的数据模式版本；结构变化时必须递增，旧索引据此失效。 */
export const KEYWORDS_SCHEMA_VERSION = '1.0.0';

/** 与 KeywordIndex 的七个字段一一对应，便于把候选词放回正确位置。 */
export type KeywordCategory =
  | 'topics'
  | 'methods'
  | 'tasks'
  | 'objects'
  | 'datasets'
  | 'metrics'
  | 'conclusions';

export const KEYWORD_CATEGORIES: readonly KeywordCategory[] = [
  'topics',
  'methods',
  'tasks',
  'objects',
  'datasets',
  'metrics',
  'conclusions',
];

export function isKeywordCategory(value: unknown): value is KeywordCategory {
  return typeof value === 'string' && (KEYWORD_CATEGORIES as readonly string[]).includes(value);
}

/** 界面上逐项标注来源时使用的固定文案，避免各入口各写一套。 */
export const KEYWORD_SOURCE_LABELS: Record<KeywordSource, string> = {
  author: '作者',
  model: 'AI 推断',
  extracted: '已有词库',
  alias: '已有词库（别名）',
};

export interface KeywordSettings {
  /** 默认关闭：未显式启用时不发起任何 AI 请求。 */
  aiEnabled: boolean;
  /** 每篇写入的关键词上限。 */
  maxKeywordsPerItem: number;
  /** 读者可见标签数；不得超过契约上限 MAX_READER_TAGS。 */
  readerTagCount: number;
  /** 新词容器容量（按词去重计数）。 */
  newTermCapacity: number;
  /** 是否把用户勾选的词写成 Zotero 标签（默认关闭）。 */
  writeZoteroTags: boolean;
  /** 别名表条数上限，超过时提示改用文件维护。 */
  maxAliasEntries: number;
}

export const DEFAULT_KEYWORD_SETTINGS: KeywordSettings = {
  aiEnabled: false,
  maxKeywordsPerItem: DEFAULT_KEYWORDS_PER_ITEM,
  readerTagCount: DEFAULT_READER_TAG_COUNT,
  newTermCapacity: DEFAULT_NEW_TERM_CAPACITY,
  writeZoteroTags: DEFAULT_WRITE_ZOTERO_TAGS,
  maxAliasEntries: 500,
};

function positiveInteger(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.trunc(value));
}

/** 归一化设置：数量至少 1；读者标签数不超过契约上限。 */
export function normalizeKeywordSettings(patch: Partial<KeywordSettings> = {}): KeywordSettings {
  return {
    aiEnabled: patch.aiEnabled ?? DEFAULT_KEYWORD_SETTINGS.aiEnabled,
    maxKeywordsPerItem: positiveInteger(patch.maxKeywordsPerItem, DEFAULT_KEYWORD_SETTINGS.maxKeywordsPerItem),
    readerTagCount: Math.min(
      MAX_READER_TAGS,
      positiveInteger(patch.readerTagCount, DEFAULT_KEYWORD_SETTINGS.readerTagCount),
    ),
    newTermCapacity: positiveInteger(patch.newTermCapacity, DEFAULT_KEYWORD_SETTINGS.newTermCapacity),
    writeZoteroTags: patch.writeZoteroTags ?? DEFAULT_KEYWORD_SETTINGS.writeZoteroTags,
    maxAliasEntries: positiveInteger(patch.maxAliasEntries, DEFAULT_KEYWORD_SETTINGS.maxAliasEntries),
  };
}

/** 作者关键词原始输入：`extra` 的 `keywords:` 行与条目 tags。 */
export interface AuthorKeywordInput {
  extra: string | null;
  tags: readonly string[];
}

export interface AuthorKeywordCollection {
  /** 最终采用的作者关键词，已按 extra → tags 的优先级去重。 */
  terms: string[];
  fromExtra: string[];
  fromTags: string[];
  /** 与 terms 一一对应的证据标识。 */
  evidenceRefs: string[];
  /** 被排除的插件标签（`pe/` 前缀）。 */
  excludedTags: string[];
  notes: string[];
}

export interface KeywordCandidate {
  /** 原文术语，保持原语言与写法。 */
  term: string;
  /** 归一后的规范词。 */
  normalized: string;
  /** 规范词在词库中的首选写法，供标签展示。 */
  canonicalDisplay: string;
  language: string | null;
  source: KeywordSource;
  category: KeywordCategory;
  evidenceRefs: string[];
  /** 是否不在词库中（需要进入新词确认清单）。 */
  isNew: boolean;
  /** 是否已进入新词容器（容器满时为 false）。 */
  queuedNewTerm: boolean;
  /** 默认勾选（按来源优先级取前 N 个）。 */
  defaultSelected: boolean;
  originLabel: string;
}

export interface KeywordCandidateInput {
  material: PaperMaterial;
  /** 未提供时使用已登记的作者关键词或注入的来源函数。 */
  author?: AuthorKeywordInput | null;
  collections?: readonly CollectionRef[];
}

export interface CandidateRequest {
  /** 只处理用户选中的条目；不会自动扩到整库。 */
  items: readonly KeywordCandidateInput[];
  /** AI 发送确认；缺失时不调用 AI，降级为仅作者关键词。 */
  aiConfirmation?: AiConfirmation | null;
}

export interface KeywordProposal {
  itemKey: string;
  identity: WorkIdentity;
  materialHash: string;
  candidates: KeywordCandidate[];
  authorCount: number;
  modelCount: number;
  vocabularyHitCount: number;
  aiUsed: boolean;
  aiFromCache: boolean;
  notes: string[];
}

export interface KeywordProposalBatch {
  proposals: KeywordProposal[];
  processed: number;
  total: number;
  /** 新词容器满时暂停整批，剩余条目不再处理。 */
  paused: boolean;
  pauseReason: string | null;
  aiCalls: number;
  newTermCount: number;
  newTermCapacity: number;
}

export interface KeywordSelection {
  term: string;
  source: KeywordSource;
  category?: KeywordCategory | null;
  evidenceRefs?: readonly string[];
  language?: string | null;
}

export interface KeywordConfirmRequest {
  /** `libraryId/itemKey`。 */
  itemKey: string;
  selections: readonly KeywordSelection[];
  /** 用户显式勾选要写入 Zotero 标签的术语；未提供时视为全部已接受术语。 */
  zoteroTagTerms?: readonly string[] | null;
}

export interface KeywordRejection {
  term: string;
  reason: string;
}

export interface KeywordConfirmOutcome {
  status: 'written' | 'denied' | 'partial';
  itemKey: string;
  accepted: KeywordTerm[];
  rejected: KeywordRejection[];
  index: KeywordIndex | null;
  tagWrite: WriteOutcome | null;
  tagsRequested: string[];
  note: string | null;
}

export interface NewTermEntry {
  normalized: string;
  display: string;
  language: string | null;
  category: KeywordCategory;
  sources: KeywordSource[];
  /** 出现次数（按词去重计数）。 */
  count: number;
  itemKeys: string[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export type NewTermAddResult = 'added' | 'existing' | 'full' | 'invalid';

export interface NewTermAddInput {
  term: string;
  normalized: string;
  language: string | null;
  category: KeywordCategory;
  source: KeywordSource;
  itemKey: string;
  at: string;
}

export interface NewTermCollector {
  readonly capacity: number;
  readonly size: number;
  readonly isFull: boolean;
  add(input: NewTermAddInput): NewTermAddResult;
  entries(): NewTermEntry[];
  clear(): void;
  remove(normalized: string): boolean;
}

export interface VocabularyEntry {
  normalized: string;
  display: string;
  language: string | null;
  categories: KeywordCategory[];
  /** 显式登记的别名（归一后）。 */
  aliases: string[];
  sources: KeywordSource[];
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
}

export interface VocabularyStore {
  get(normalized: string): VocabularyEntry | null;
  all(): VocabularyEntry[];
  upsert(entry: VocabularyEntry): void;
  remove(normalized: string): boolean;
  replaceAll(entries: readonly VocabularyEntry[]): void;
  size(): number;
  clear(): void;
}

export interface AliasEntry {
  alias: string;
  canonical: string;
}

export interface AliasTableInput {
  version?: string;
  entries: readonly AliasEntry[];
}

export interface AliasIssue {
  alias: string;
  canonical: string;
  reason: string;
}

export interface AliasTableReport {
  version: string;
  accepted: number;
  rejected: AliasIssue[];
  warnings: string[];
  entryCount: number;
  exceedsLimit: boolean;
}

export interface AliasTable {
  readonly version: string;
  readonly size: number;
  /** 只做显式映射；未登记时返回 null，绝不做相似度合并。 */
  resolve(term: string): { canonical: string; viaAlias: boolean } | null;
  entries(): AliasEntry[];
}

export interface StoredKeywordIndex {
  /** `libraryId/itemKey`。 */
  itemKey: string;
  /** 建索引时的文献身份，检索结果据此追溯到条目。 */
  identity: WorkIdentity;
  index: KeywordIndex;
  /** 该条目所属收藏夹键；检索时用于筛选。 */
  collections: string[];
}

export interface KeywordIndexStore {
  get(itemKey: string): StoredKeywordIndex | null;
  put(record: StoredKeywordIndex): void;
  all(): StoredKeywordIndex[];
  remove(itemKey: string): boolean;
  replaceAll(records: readonly StoredKeywordIndex[]): void;
  size(): number;
  clear(): void;
}

export interface TagRemovalPreview {
  tag: string;
  plan: TagRemovalPlan;
  /** 会被一并删除的插件词库术语（展示名）。 */
  vocabularyTerms: string[];
  affectedIndexItems: number;
  requiresTypedConfirmation: true;
  includesUserTags: boolean;
  note: string;
}

export interface TagRemovalOutcome {
  status: 'removed' | 'denied' | 'failed';
  tag: string;
  snapshotId: string | null;
  storage: WriteOutcome | null;
  removedVocabularyTerms: string[];
  updatedIndexItems: number;
  note: string | null;
}

export interface TagRemovalRollback {
  status: 'rolled_back' | 'not_found';
  snapshotId: string;
  restoredVocabularyTerms: number;
  restoredIndexItems: number;
  storage: WriteOutcome | null;
  note: string | null;
}

export interface TagRemovalSnapshot {
  snapshotId: string;
  tag: string;
  createdAt: string;
  plan: TagRemovalPlan;
  vocabulary: VocabularyEntry[];
  indexes: StoredKeywordIndex[];
}

export interface EmbeddingStatus {
  configured: boolean;
  enabled: boolean;
}

export interface EmbeddingMaterial {
  materialId: string;
  text: string;
}

/**
 * 模块对外接口：实现契约的 `KeywordsService`，并补上界面与集成需要的扩展方法。
 * 扩展方法不属于公共契约，12 可直接按需接线。
 */
export interface KeywordsServiceMethods extends KeywordsService {
  buildIndex(material: PaperMaterial, ctx: JobContext): Promise<ProviderResult<KeywordIndex>>;
  search(
    query: KeywordQuery,
    collection: CollectionRef | null,
    ctx: JobContext,
  ): Promise<ProviderResult<import('../../contracts/keywords.js').KeywordHit[]>>;

  getSettings(): KeywordSettings;
  configureSettings(patch: Partial<KeywordSettings>): KeywordSettings;

  setAliasTable(input: AliasTableInput): AliasTableReport;
  aliasReport(): AliasTableReport;
  setTaxonomyVersion(version: string): void;
  getTaxonomyVersion(): string;

  collectAuthorKeywords(input: AuthorKeywordInput & { itemKey?: string | null }): AuthorKeywordCollection;
  registerCollections(itemKey: string, collections: readonly CollectionRef[]): void;

  proposeCandidates(
    request: CandidateRequest,
    ctx: JobContext,
  ): Promise<ProviderResult<KeywordProposalBatch>>;
  pendingProposals(): KeywordProposal[];
  /** 关闭界面时丢弃未确认词；内存中的 AI 结果保留，供同会话复用。 */
  discardPending(): number;

  confirmItem(
    request: KeywordConfirmRequest,
    ctx: JobContext,
  ): Promise<ProviderResult<KeywordConfirmOutcome>>;

  readerTags(terms: readonly KeywordTerm[], limit?: number | null): string[];
  getIndex(ref: ItemRef): KeywordIndex | null;
  listIndexes(): StoredKeywordIndex[];
  vocabularySnapshot(): VocabularyEntry[];
  newTerms(): NewTermEntry[];

  previewTagRemoval(tag: string, ctx: JobContext): Promise<ProviderResult<TagRemovalPreview>>;
  removeTag(
    preview: TagRemovalPreview,
    typedConfirmation: string,
    ctx: JobContext,
  ): Promise<ProviderResult<TagRemovalOutcome>>;
  rollbackTagRemoval(snapshotId: string, ctx: JobContext): Promise<ProviderResult<TagRemovalRollback>>;

  embeddingStatus(): EmbeddingStatus;
  /** 默认不启用；未配置或未获授权时不上传任何材料。 */
  requestEmbeddings(
    materials: readonly EmbeddingMaterial[],
    allowUpload: boolean,
    ctx: JobContext,
  ): Promise<ProviderResult<number[][]>>;
}
