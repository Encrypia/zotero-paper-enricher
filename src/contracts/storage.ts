import type { CitationCoverage, CitationDirection, CitationEdge, CitationSourceCount } from './citations.js';
import type { CollectionRef, ItemRef, WorkIdentity } from './identity.js';
import type { JobContext } from './jobs.js';
import type { JournalMetric } from './metrics.js';
import type { AiNote } from './notes.js';
import type { Provenance } from './provenance.js';
import type { ProviderResult } from './results.js';

/**
 * 存储记录种类。每种记录独立版本化，迁移不改动 Zotero 数据库表。
 * 附件仍由 Zotero 管理，本插件的独立存储不声称随 Zotero 自动同步。
 */
export const STORAGE_RECORD_KINDS = [
  'abstract',
  'metrics',
  'citations',
  'ai_note',
  'keyword_index',
  'job',
  'provenance',
  'history',
] as const;

export type StorageRecordKind = (typeof STORAGE_RECORD_KINDS)[number];

/** 字段归属：摘要写 abstractNote；指标不得占用 libraryCatalog/callNumber；AI 简记不覆盖摘要。 */
export const FIELD_OWNERSHIP = {
  abstract: 'abstractNote',
  metrics: 'plugin-storage-only',
  aiNote: 'plugin-storage-only',
  tags: 'tags',
} as const;

export interface StoredAbstract {
  text: string | null;
  provenance: Provenance | null;
  schemaVersion: string;
}

export interface AbstractWriteRequest {
  item: ItemRef;
  /** 预览时读到的当前值；写入前会重新读取比对，防止覆盖用户编辑。 */
  expectedCurrentValue: string | null;
  text: string;
  provenance: Provenance;
  /** 用户确认过的预览（手动粘贴或人工复核结果）为 true。 */
  userConfirmed: boolean;
}

export type WriteStatus = 'written' | 'skipped' | 'conflict' | 'denied' | 'failed';

export interface WriteOutcome {
  status: WriteStatus;
  writtenFields: string[];
  /** skipped/conflict/denied 的原因说明。 */
  reason: string | null;
  /** 冲突预览：写入前的值与将写入的值。 */
  conflictPreview: string | null;
  /** 撤销令牌；只有 status='written' 时非 null。 */
  undoToken: string | null;
}

export interface HistoryEntry {
  at: string;
  action: string;
  field: string | null;
  previousValue: string | null;
  newValue: string | null;
  undoToken: string | null;
  /** v1.1.0：谁发起的变更。 */
  actor: 'user' | 'agent' | 'plugin' | 'external' | 'unknown';
  clientId: string | null;
  requestId: string | null;
  operationId: string | null;
}

/**
 * 标签移除计划：执行前必须先生成并让用户确认。
 *
 * 范围是全库（跨收藏夹）；`requiresTypedConfirmation` 要求用户输入标签原文，
 * 避免误触。执行前需快照原标签，以支持整体回滚。
 */
export interface TagRemovalPlan {
  tag: string;
  scope: 'library';
  itemCount: number;
  collectionCount: number;
  /** 前若干个受影响条目，供预览。 */
  sample: ItemRef[];
  /** 是否包含无 `pe/` 前缀的用户标签。 */
  includesUserTags: boolean;
  requiresTypedConfirmation: true;
  undoToken: string;
}

export type ItemAddStatus = 'created' | 'linked_existing' | 'already_present' | 'denied' | 'failed';

export interface ItemAddOutcome {
  status: ItemAddStatus;
  item: ItemRef | null;
  reason: string | null;
  undoToken: string | null;
}

export interface StoredCitationGraph {
  identity: WorkIdentity;
  direction: CitationDirection;
  edges: CitationEdge[];
  counts: CitationSourceCount[];
  coverage: CitationCoverage[];
  schemaVersion: string;
}

export interface StoredMetricSet {
  journalKey: string;
  metrics: JournalMetric[];
  schemaVersion: string;
}

export interface StoredNoteSet {
  item: ItemRef;
  variants: AiNote[];
  schemaVersion: string;
}

export interface StorageExport {
  schemaVersion: string;
  exportedAt: string;
  records: StorageExportRecord[];
}

export interface StorageExportRecord {
  kind: StorageRecordKind;
  key: string;
  payload: unknown;
}

export interface MigrationReport {
  fromVersion: string;
  toVersion: string;
  applied: string[];
  skipped: string[];
}

/**
 * 唯一允许写入 Zotero 的服务。
 *
 * 约束：
 * - 写入集中在此：权限检查、写前重查、只补缺省值、冲突预览、写入日志都在实现内完成；
 * - 撤销只允许撤销本插件写入且当前值仍等于插件写入值的变更；
 * - 其他模块不得直接调用 Zotero 写入 API。
 */
export interface StorageService {
  resolveIdentity(ref: ItemRef, ctx: JobContext): Promise<ProviderResult<WorkIdentity>>;
  readAbstract(ref: ItemRef, ctx: JobContext): Promise<ProviderResult<StoredAbstract>>;
  writeAbstract(request: AbstractWriteRequest, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  writeNote(item: ItemRef, note: AiNote, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  readNotes(item: ItemRef, ctx: JobContext): Promise<ProviderResult<StoredNoteSet>>;
  writeTags(item: ItemRef, tags: string[], ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  readCitationGraph(
    identity: WorkIdentity,
    direction: CitationDirection,
    ctx: JobContext,
  ): Promise<ProviderResult<StoredCitationGraph>>;
  writeCitationGraph(graph: StoredCitationGraph, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  writeMetrics(metrics: StoredMetricSet, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  history(ref: ItemRef, ctx: JobContext): Promise<ProviderResult<HistoryEntry[]>>;
  undo(undoToken: string, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  /** 全库移除某标签：先生成计划，用户按计划二次确认后才执行。 */
  planTagRemoval(tag: string, ctx: JobContext): Promise<ProviderResult<TagRemovalPlan>>;
  removeTag(plan: TagRemovalPlan, typedConfirmation: string, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  /** 新建条目并加入目标收藏夹；已存在同标识条目时转为 linked_existing。 */
  addItemFromIdentity(
    identity: WorkIdentity,
    target: CollectionRef | null,
    ctx: JobContext,
  ): Promise<ProviderResult<ItemAddOutcome>>;
  /** 条目已在库但不在目标收藏夹：直接加入，不新建条目。 */
  addExistingItemToCollection(
    ref: ItemRef,
    target: CollectionRef,
    ctx: JobContext,
  ): Promise<ProviderResult<ItemAddOutcome>>;
  exportJson(ctx: JobContext): Promise<ProviderResult<StorageExport>>;
  importJson(payload: StorageExport, ctx: JobContext): Promise<ProviderResult<MigrationReport>>;
  migrate(ctx: JobContext): Promise<ProviderResult<MigrationReport>>;
}
