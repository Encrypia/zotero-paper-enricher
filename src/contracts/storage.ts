import type {AttachmentRef} from './fulltext.js';
import type { CitationCoverage, CitationDirection, CitationEdge, CitationSourceCount } from './citations.js';
import type { WorkAffiliation } from './affiliation.js';
import type { CollectionRef, ItemRef, JournalIdentity, WorkIdentity } from './identity.js';
import type { JobContext } from './jobs.js';
import type { JournalMetric } from './metrics.js';
import type { AiNote, NoteVariant } from './notes.js';
import type { Provenance } from './provenance.js';
import type { RecommendationStatusFlag } from './recommendations.js';
import type { ProviderResult } from './results.js';

/**
 * 存储记录种类。每种记录独立版本化，迁移不改动 Zotero 数据库表。
 * 附件仍由 Zotero 管理，本插件的独立存储不声称随 Zotero 自动同步。
 */
export const STORAGE_RECORD_KINDS = [
  'abstract',
  'affiliation',
  'metrics',
  'citations',
  'ai_note',
  'job',
  'provenance',
  'history',
  /**
   * 插件内部状态标记（v1.7.0）：迁移台账等“某个状态点是否发生过”。
   *
   * 只保存 key 与记录时间，不保存任意业务值：云同步会对记录载荷做字段白名单清洗，
   * 任意结构无法安全跨设备传输。状态标记因此可以随插件数据同步。
   */
  'state',
  /**
   * 已废弃：AI 关键词索引在 0.4.24 被移除（只保留 OpenAlex/EuropePMC 的作者关键词）。
   *
   * 保留这个种类只为一次性清理旧记录，插件不再写入它，界面与同步也不再读取。
   */
  'keyword_index',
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
  /** v1.1.3：逐次审计字段；缺省时由实现从 JobContext 与配置推断。 */
  operationId?: string | null;
  clientId?: string | null;
  actor?: HistoryActor | null;
}

/**
 * 书目字段回填请求。
 *
 * 只填空值：storage 会重新读取条目当前值，非空的字段一律跳过，
 * 因此可以安全地整批跑（不会覆盖用户已编辑的题名/期刊/年份）。
 */
export interface MetadataFillRequest {
  item: ItemRef;
  /** 候选字段值（Zotero 字段名 → 值）；只写当前为空的。 */
  fields: Record<string, string>;
  /** 作者；仅当条目当前没有任何作者时写入。 */
  creators?: Array<{ firstName: string | null; lastName: string | null; name: string | null }>;
}

export interface MetadataFillOutcome {
  /** 实际写入的字段名。 */
  writtenFields: string[];
  /** 实际写入的作者数（0 表示保留原样）。 */
  writtenCreators: number;
  /** 因已存在值而跳过的字段名。 */
  skippedFields: string[];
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

/** 变更发起方（v1.1.3 提取为具名类型，供多处复用）。 */
export type HistoryActor = 'user' | 'agent' | 'plugin' | 'external' | 'unknown';

export interface HistoryEntry {
  at: string;
  action: string;
  field: string | null;
  previousValue: string | null;
  newValue: string | null;
  undoToken: string | null;
  /** v1.1.0：谁发起的变更。 */
  actor: HistoryActor;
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
  /** v1.1.3：受影响的文库；省略时实现按服务配置推断。 */
  libraryIds?: number[];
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
  /** 按原文编号索引，缺少DOI为null；未知顺序的DOI不强行放入编号位。 */
  referenceDoiList?: Array<string | null>;
  unpositionedDois?: string[];
  referenceOrderConfirmed?: boolean;
  identity: WorkIdentity;
  direction: CitationDirection;
  edges: CitationEdge[];
  counts: CitationSourceCount[];
  coverage: CitationCoverage[];
  schemaVersion: string;
}

/** 用户计数与后台 DOI 索引的独立读模型；列表长度绝不充当来源总数。 */
export type StoredCitationSummary = Omit<StoredCitationGraph, 'edges' | 'referenceDoiList' | 'unpositionedDois'> & { count: number | null; edgeCount: number; pending: boolean };

export function citationRecord(graph: StoredCitationGraph): { count: number | null; doiList: Array<string | null> } {
  const count = graph.counts.find(value => value.count !== null && Number.isInteger(value.count) && value.count >= 0)?.count ?? null;
  if (graph.direction === 'references' && graph.referenceDoiList) return {count,doiList:[...graph.referenceDoiList]};
  const dois = graph.edges.map(edge => graph.direction === 'references' ? edge.citedWork.doi : edge.citingWork.doi);
  const doiList = [...new Set(dois.flatMap(value => {
    const doi = value?.trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '') ?? '';
    return /^10\.\d{4,9}\/\S+$/.test(doi) ? [doi] : [];
  }))];
  return { count, doiList };
}

export interface StoredMetricSet {
  journalKey: string;
  /** 即使尚无 IF/分区，也能登记期刊身份。 */
  journal?: JournalIdentity;
  metrics: JournalMetric[];
  schemaVersion: string;
}

export interface StoredNoteSet {
  item: ItemRef;
  /**
   * v1.1.2：统一为 `NoteVariant`（区分 AI 生成版与用户编辑版）。
   * 兼容旧记录：早期写入的是裸 `AiNote`，读取方必须先调用 `normalizeNoteVariants()`。
   */
  variants: (AiNote | NoteVariant)[];
  schemaVersion: string;
}

/** 把旧记录里的裸 AiNote 包装成 NoteVariant；已是 NoteVariant 的原样返回。 */
export function normalizeNoteVariants(variants: readonly (AiNote | NoteVariant)[]): NoteVariant[] {
  return variants.map((entry) =>
    'variant' in entry && 'note' in entry
      ? (entry as NoteVariant)
      : { variant: 'ai_generated', note: entry as AiNote, editedAt: null },
  );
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
 * 附件写入能力（v1.1.1）。
 *
 * 附件始终由 Zotero 管理；本接口只描述"暂存 → 提交 / 丢弃"的受控流程，
 * 由 storage 实现并在 12 绑定真实 Zotero API。下载失败必须丢弃暂存文件。
 */
export interface AttachmentWriteRequest {
  item: ItemRef;
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
  /** 校验和（sha256 十六进制），用于跨运行去重。 */
  checksum: string;
}

export interface AttachmentStore {
  /** 写入暂存位置；成功后返回暂存附件引用。 */
  stageAttachment(request: AttachmentWriteRequest, ctx: JobContext): Promise<ProviderResult<ItemRef>>;
  /** 把暂存附件挂到条目上；失败时必须保留暂存以便重试或丢弃。 */
  commitAttachment(staged: ItemRef, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  /** 丢弃暂存文件（取消或校验失败时调用）。 */
  discardAttachment(staged: ItemRef, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  /** 按校验和查找已有附件，避免重复下载。 */
  findAttachmentByChecksum(
    item: ItemRef,
    checksum: string,
    ctx: JobContext,
  ): Promise<ProviderResult<ItemRef | null>>;
}

/** 机构与国家的持久化能力（v1.1.1），供手动编辑与跨会话复用。 */
export interface AffiliationStore {
  readAffiliation(ref: ItemRef, ctx: JobContext): Promise<ProviderResult<WorkAffiliation | null>>;
  writeAffiliation(
    ref: ItemRef,
    affiliation: WorkAffiliation,
    ctx: JobContext,
  ): Promise<ProviderResult<WriteOutcome>>;
}

export interface StoredAffiliation {
  item: ItemRef;
  affiliation: WorkAffiliation;
  schemaVersion: string;
}

/**
 * `extra` 字段读写（v1.1.2）。
 *
 * 用于与 Ethereal Style 共享的 `remark:` 通道，以及 `keywords:` 行。
 * 必须按行匹配，不能按固定行号（Linter 等插件会重排 extra）。
 */
export interface ExtraFieldStore {
  readExtra(ref: ItemRef, ctx: JobContext): Promise<ProviderResult<string>>;
  /** 只替换/追加指定的键行；`mode='fill'` 时已有值不动。 */
  writeExtraLine(
    ref: ItemRef,
    key: string,
    value: string,
    mode: 'fill' | 'overwrite',
    ctx: JobContext,
  ): Promise<ProviderResult<WriteOutcome>>;
}

/**
 * 收藏夹成员与归属查询（v1.1.3，只读）。
 *
 * 10 需要它判断候选是否已在收藏夹，11 需要它做状态标注。
 * 只读，不得通过本接口修改收藏夹。
 */
export interface CollectionQueryStore {
  listCollectionItems(
    collection: CollectionRef,
    options: { includeSubcollections: boolean },
    ctx: JobContext,
  ): Promise<ProviderResult<ItemRef[]>>;
  /** 条目所属的全部收藏夹；不在任何收藏夹时返回空数组。 */
  memberships(item: ItemRef, ctx: JobContext): Promise<ProviderResult<CollectionRef[]>>;
}

/** 推荐状态（不感兴趣/已读/稍后读/已忽略）的持久化（v1.1.3）。 */
export interface RecommendationStateStore {
  readState(item: ItemRef, ctx: JobContext): Promise<ProviderResult<RecommendationStatusFlag[]>>;
  writeState(
    item: ItemRef,
    flags: RecommendationStatusFlag[],
    ctx: JobContext,
  ): Promise<ProviderResult<WriteOutcome>>;
}

/** 已保存指标的读取能力（v1.1.3），供 UI 与 06 复用。 */
export interface MetricsStore {
  readMetrics(journalKey: string, ctx: JobContext): Promise<ProviderResult<JournalMetric[]>>;
}

/**
 * 内部状态标记（v1.7.0）。
 *
 * 用途：记录“某个一次性动作已经发生”这类极小状态（例如迁移台账的
 * `applied:<id>` / `attempted:<id>`），替代散落在 prefs 里的布尔。
 *
 * 为什么不是通用的 key-value 存储：
 * - 云同步对记录载荷做字段白名单清洗（见 app/cloud-record-model.ts），
 *   任意结构无法安全跨设备传输；
 * - 台账只需要“存在性 + 时间”，用记录本身的 `updatedAt` 表达即可，
 *   多端合并时不会产生载荷冲突与冲突归档。
 */
export interface StateMarker {
  key: string;
  /** 标记写入时间（ISO 8601），来自记录本身而不是载荷。 */
  updatedAt: string;
}

export interface StateMarkerStore {
  /** 读取单个标记；不存在返回 not_found。 */
  readMarker(key: string, ctx: JobContext): Promise<ProviderResult<StateMarker | null>>;
  /** 写入/刷新标记；重复写入视为更新（刷新 updatedAt）。 */
  writeMarker(key: string, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  /** 删除标记；不存在返回 skipped。 */
  removeMarker(key: string, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  /** 列出全部标记，供台账读取。 */
  listMarkers(ctx: JobContext): Promise<ProviderResult<StateMarker[]>>;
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
  readCitationSummary?(identity: WorkIdentity, direction: CitationDirection, ctx: JobContext): Promise<ProviderResult<StoredCitationSummary>>;
  appendCitationPage?(graph: StoredCitationGraph, ctx: JobContext): Promise<ProviderResult<StoredCitationSummary>>;
  splitMismatchedPdf?(request:{item:ItemRef;attachment:AttachmentRef;pdfTitle:string;pdfDoi:string|null;expectedTitle:string;userConfirmed:boolean},ctx:JobContext):Promise<ProviderResult<ItemRef>>;
  resolveIdentity(ref: ItemRef, ctx: JobContext): Promise<ProviderResult<WorkIdentity>>;
  readAbstract(ref: ItemRef, ctx: JobContext): Promise<ProviderResult<StoredAbstract>>;
  writeAbstract(request: AbstractWriteRequest, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  /**
   * 回填书目字段（题名/期刊/年份/卷期页/作者）：只写空值，不覆盖已有内容。
   *
   * 用于修复通过 DOI 新建时只写了 `title + DOI` 的"瘦条目"——这类条目连
   * `resolveJournal()` 都查不到刊，导致期刊指标也缺失。
   */
  fillItemMetadata?(
    request: MetadataFillRequest,
    ctx: JobContext,
  ): Promise<ProviderResult<MetadataFillOutcome>>;
  writeNote(item: ItemRef, note: AiNote, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  readNotes(item: ItemRef, ctx: JobContext): Promise<ProviderResult<StoredNoteSet>>;
  writeTags(item: ItemRef, tags: string[], ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  /**
   * 写标签约定：插件写入的标签必须带 `pe/` 前缀（见 `namespacedTag()`），
   * 由 storage 统一拼接；调用方不得自行拼接前缀，也不得删除用户已有标签。
   */
  readCitationGraph(
    identity: WorkIdentity,
    direction: CitationDirection,
    ctx: JobContext,
  ): Promise<ProviderResult<StoredCitationGraph>>;
  writeCitationGraph(graph: StoredCitationGraph, ctx: JobContext, options?: { checkpoint?: boolean }): Promise<ProviderResult<WriteOutcome>>;
  writeMetrics(metrics: StoredMetricSet, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  history(ref: ItemRef, ctx: JobContext): Promise<ProviderResult<HistoryEntry[]>>;
  undo(undoToken: string, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  /** 全库移除某标签：先生成计划，用户按计划二次确认后才执行。 */
  planTagRemoval(tag: string, ctx: JobContext): Promise<ProviderResult<TagRemovalPlan>>;
  removeTag(plan: TagRemovalPlan, typedConfirmation: string, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  /**
   * 新建条目并加入目标收藏夹；已存在同标识条目时转为 linked_existing。
   *
   * `options.libraryId` 用于「目标只有文库、没有收藏夹」的情况（`target` 传 null），
   * 让用户可以指定把条目建到哪一个文库。
   */
  addItemFromIdentity(
    identity: WorkIdentity,
    target: CollectionRef | null,
    ctx: JobContext,
    options?: { libraryId?: number | null },
  ): Promise<ProviderResult<ItemAddOutcome>>;
  /** 批量移出收藏夹（不删除条目）。 */
  removeExistingItemsFromCollection?(
    items: ItemRef[],
    target: CollectionRef,
    ctx: JobContext,
  ): Promise<ProviderResult<{ status: 'removed' | 'not_present' | 'denied' | 'failed'; items: ItemRef[]; reason: string | null; undoToken: string | null }>>;
  /** 条目已在库但不在目标收藏夹：直接加入，不新建条目。 */
  addExistingItemToCollection(
    ref: ItemRef,
    target: CollectionRef,
    ctx: JobContext,
  ): Promise<ProviderResult<ItemAddOutcome>>;
  exportJson(ctx: JobContext): Promise<ProviderResult<StorageExport>>;
  importJson(payload: StorageExport, ctx: JobContext): Promise<ProviderResult<MigrationReport>>;
  migrate(ctx: JobContext): Promise<ProviderResult<MigrationReport>>;
  /** v1.1.1 可选能力：附件暂存/提交/去重。未提供时 04 必须降级为"不落库"。 */
  attachments?: AttachmentStore;
  /** v1.1.1 可选能力：机构与国家持久化。未提供时手动编辑只保留在内存。 */
  affiliations?: AffiliationStore;
  /** v1.1.2 可选能力：`extra` 读写（remark / keywords 行）。未提供时 08/09 必须降级。 */
  extra?: ExtraFieldStore;
  /** v1.1.3 可选能力：收藏夹成员与归属只读查询。未提供时 10/11 必须降级标注。 */
  collections?: CollectionQueryStore;
  /** v1.1.3 可选能力：推荐状态持久化。未提供时状态只在内存。 */
  recommendationState?: RecommendationStateStore;
  /** v1.1.3 可选能力：已保存指标读取。未提供时 UI 只能显示本次抓取结果。 */
  metrics?: MetricsStore;
  /** v1.7.0 可选能力：插件内部状态标记（迁移台账）。未提供时调用方退回 prefs。 */
  state?: StateMarkerStore;
}
