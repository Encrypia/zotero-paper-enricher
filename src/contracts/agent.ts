import type { CollectionRef, ItemRef } from './identity.js';
import type { JobProgress } from './jobs.js';
import type { NoteVariant } from './notes.js';
import type { LocatedText } from './fulltext.js';
import type { WorkAffiliation } from './affiliation.js';
import type { StoredAbstract } from './storage.js';
import type { ProviderError } from './errors.js';
import { isIsoDateTime } from './provenance.js';
import type { ProviderResult } from './results.js';
import type { OutcomeStatus } from './status.js';
import type { HistoryActor } from './storage.js';

/**
 * Agent 接入契约（v1.2.0）。
 *
 * 定位：本文件描述的是**入站**能力面——外部 Agent（Codex/GPT 等）通过本机
 * HTTP / MCP 调用插件。它与 `ServiceMap` 里的业务服务方向相反：
 * 业务服务被模块消费，Agent 能力面消费业务服务。因此不放进 `SERVICE_NAMES`，
 * 由 12 在启动时单独接线。
 *
 * 硬性约束：
 * - 鉴权独立于"来自 localhost"：必须已配对，且权限按 clientId 判定；
 * - 客户端自报名称不可信，只用于展示；
 * - 审计不得记录密钥或全文，只记材料引用、范围/字符数与哈希；
 * - 不记录或声称获取模型内部思考；
 * - 观察到的他人改动标为 external/unknown，不得冒认为某 Agent 的操作。
 */

/** 协议版本，与契约版本独立演进。 */
export const AGENT_PROTOCOL_VERSION = '1.1.0';

/** 首版启用的工具。 */
export const AGENT_TOOL_NAMES = [
  'get_capabilities',
  'get_selection',
  'search_items',
  'get_items',
  'get_note',
  'get_affiliations',
  'get_abstract',
  'get_text_chunks',
  'get_item_details',
  'list_collections',
  'get_citation_network',
  'recommend_items',
  'add_to_collection',
  'remove_from_collection',
  'refresh_item_metadata',
  'start_enrichment',
  'get_job',
  'cancel_job',
  'retry_failed',
  'query_activity',
  'get_changes',
] as const;

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

/** 后续版本预留；首版必须在 get_capabilities 里标为不可用。 */
export const AGENT_FUTURE_TOOL_NAMES = [
  'revert_operation',
] as const;

export type AgentFutureToolName = (typeof AGENT_FUTURE_TOOL_NAMES)[number];

/**
 * 只读：简记与关键词（v1.3.0）。
 *
 * 外部 Agent 只能**读**插件已生成的内容，不触发任何模型调用：
 * 生成走插件自己的 AI Key（AI 供应商配置），与 MCP 接入无关。
 */
export interface AgentNoteView {
  item: ItemRef;
  /** AI 生成版与用户编辑版分别返回；尚未生成时为空数组。 */
  variants: NoteVariant[];
  /** `extra` 里的一句话概括（与 Ethereal Style 共用同一字段）。 */
  remark: string | null;
  /** 是否有任一版本；false 时表示从未生成。 */
  hasNote: boolean;
}

/** 论文作者发表机构；与学位论文的 university 字段无关。 */
export interface AgentAffiliationView {
  item: ItemRef;
  /** 插件已保存的机构、国家、来源及人工编辑状态；未保存为 null。 */
  affiliation: WorkAffiliation | null;
  /** false 仅表示插件没有保存可用机构或国家，不代表论文没有作者机构。 */
  hasAffiliation: boolean;
}

/** 由 12 注入的读取端口；实现只读，不得写入。 */
export interface AgentContentReader {
  /** 只读插件机构词条，不从 university 字段推断，不抓取或调用 AI。 */
  readAffiliation?(item: ItemRef, ctx: import('./jobs.js').JobContext): Promise<ProviderResult<WorkAffiliation | null>>;
  /** 只读现有摘要；不得调用生成或补全服务。未接线时能力不可用。 */
  readAbstract?(item: ItemRef, ctx: import('./jobs.js').JobContext): Promise<ProviderResult<StoredAbstract>>;
  /** 只读取已有本地 PDF，不查找、下载附件或调用 AI。页码未知时保留片段定位。 */
  readText?(item: ItemRef, maxPages: number, ctx: import('./jobs.js').JobContext): Promise<ProviderResult<LocatedText>>;
  readNote(
    item: ItemRef,
    ctx: import('./jobs.js').JobContext,
  ): Promise<{ variants: NoteVariant[]; remark: string | null } | null>;
}

/**
 * 权限相互独立：获得补缺权限不等于可以覆盖、删除或发起付费 AI 批处理。
 * 首版默认只授予 read + fill_missing。
 */
export const AGENT_PERMISSIONS = [
  'read',
  'fill_missing',
  /**
   * 把文献加入指定收藏夹（可新建条目）。
   *
   * 与 `override` / `delete` 相互独立：它不覆盖字段、不删除任何东西，
   * 但确实改变文库结构，因此单独授权、单独审计，并返回撤销令牌。
   */
  'write_collection',
  'write_note',
  'external_material',
  'ai_budget',
  'override',
  'delete',
  'revert',
] as const;

export type AgentPermission = (typeof AGENT_PERMISSIONS)[number];

/**
 * 默认授予 read + fill_missing + write_collection。
 *
 * `write_collection` 只新增收藏夹成员关系或新条目，不改写已有字段、不删除；
 * 是否真的写入仍由调用方（外部 AI / 用户）决定，插件只提供能力与审计。
 */
export const DEFAULT_AGENT_PERMISSIONS: readonly AgentPermission[] = [
  'read',
  'fill_missing',
  'write_collection',
];

/** 首版明确不开放的能力，用于文档与 get_capabilities 的说明。 */
export const DISABLED_AGENT_PERMISSIONS: readonly AgentPermission[] = [
  'override',
  'delete',
  'ai_budget',
  'revert',
];

export interface AgentClientIdentity {
  /** 配对后签发的稳定标识；不是客户端自报的名称。 */
  clientId: string;
  /** 客户端自报名称，仅用于展示，**不可作为认证依据**。 */
  displayName: string;
  pairedAt: string;
  permissions: AgentPermission[];
  revokedAt: string | null;
}

export interface AgentToolStatus {
  name: AgentToolName | AgentFutureToolName;
  available: boolean;
  unavailableReason: string | null;
  requiredPermissions: AgentPermission[];
}

export interface AgentCapabilities {
  pluginVersion: string;
  protocolVersion: string;
  contractsVersion: string;
  /** Zotero 实例标识；跨实例不得混用快照与任务。 */
  instanceId: string;
  ready: boolean;
  /** 未就绪时给出可展示的原因（不暴露内部堆栈）。 */
  notReadyReason: string | null;
  tools: AgentToolStatus[];
  permissions: AgentPermission[];
}

/** 选择快照有效期：10 分钟。过期后必须重新获取，不得静默重读选择。 */
export const SELECTION_SNAPSHOT_TTL_MS = 10 * 60_000;

export interface SelectionSnapshot {
  snapshotId: string;
  instanceId: string;
  libraryId: number;
  /** 仅文献条目；笔记、附件、网页、已删除、订阅与插件占位条目已排除。 */
  items: ItemRef[];
  createdAt: string;
  expiresAt: string;
  /** 被忽略的条目数，用于向用户解释"为什么只有这些"。 */
  ignoredCount: number;
  /** 选择版本标识；用于检测用户是否又改了选择。 */
  selectionVersion: string;
}

export function createSelectionSnapshot(patch: {
  snapshotId: string;
  instanceId: string;
  libraryId: number;
  items: ItemRef[];
  createdAt: string;
  ignoredCount?: number;
  selectionVersion: string;
  ttlMs?: number;
}): SelectionSnapshot {
  if (!isIsoDateTime(patch.createdAt)) throw new TypeError('createdAt 必须是带时间的 ISO 8601');
  const createdAtMs = Date.parse(patch.createdAt);
  const ttl = patch.ttlMs ?? SELECTION_SNAPSHOT_TTL_MS;
  return {
    snapshotId: patch.snapshotId,
    instanceId: patch.instanceId,
    libraryId: patch.libraryId,
    items: patch.items,
    createdAt: patch.createdAt,
    expiresAt: new Date(createdAtMs + ttl).toISOString(),
    ignoredCount: patch.ignoredCount ?? 0,
    selectionVersion: patch.selectionVersion,
  };
}

export function isSnapshotExpired(snapshot: SelectionSnapshot, nowIso: string): boolean {
  const now = Date.parse(nowIso);
  const expires = Date.parse(snapshot.expiresAt);
  if (!Number.isFinite(now) || !Number.isFinite(expires)) return true;
  return now >= expires;
}

/** 补缺字段。首版只支持摘要与全文。 */
export type AgentEnrichmentField = 'abstract' | 'fulltext' | 'metrics';

/**
 * 补缺请求。
 *
 * 唯一策略是 `fill_missing`：只填空值，Agent 无法请求覆盖。
 * `dryRun=true` 时只返回将要处理的范围，不发起任何外部请求与写入。
 */
export interface AgentEnrichmentRequest {
  /** 客户端生成的请求标识，与 clientId 一起构成幂等键。 */
  requestId: string;
  /** 固定选择快照；与 items 二选一。 */
  snapshotId: string | null;
  /** 显式条目；与 snapshotId 二选一。 */
  items: ItemRef[] | null;
  fields: AgentEnrichmentField[];
  strategy: 'fill_missing';
  dryRun: boolean;
}

export interface AgentEnrichmentAccepted {
  jobId: string;
  acceptedAt: string;
  itemCount: number;
  dryRun: boolean;
  /** 因缺材料等原因将被跳过的条目数，提前告知避免误解。 */
  skippedCount: number;
}

export interface AgentJobItemResult {
  item: ItemRef;
  status: OutcomeStatus;
  /** 本次实际取用的来源；未取到为 null。 */
  provider: string | null;
  errors: ProviderError[];
  /** 未处理原因（例如"已有摘要，保留"）。 */
  note: string | null;
}

export interface AgentJobView {
  jobId: string;
  status: OutcomeStatus;
  progress: JobProgress;
  startedAt: string | null;
  finishedAt: string | null;
  items: AgentJobItemResult[];
  /** 可重试的失败条目数；身份不匹配等不可重试项不计入。 */
  retryableFailedCount: number;
  /** 进程重启导致的中断信息；无中断为 null。 */
  interruption: { reason: string; at: string } | null;
}

/** 审计事件种类。请求已受理不等于写入成功，两者必须分开记录。 */
export const AUDIT_EVENT_KINDS = [
  'request_accepted',
  'request_rejected',
  'provider_attempt',
  'item_skipped',
  'item_changed',
  'job_finished',
] as const;

export type AuditEventKind = (typeof AUDIT_EVENT_KINDS)[number];

/**
 * 审计事件。
 *
 * `summary` 与 `details` 必须已脱敏：不得包含密钥、全文或材料正文，
 * 只允许材料引用、范围/字符数、哈希与状态。
 */
export interface AuditEvent {
  auditId: string;
  at: string;
  instanceId: string;
  actor: HistoryActor;
  clientId: string | null;
  requestId: string | null;
  jobId: string | null;
  operationId: string | null;
  kind: AuditEventKind;
  libraryId: number | null;
  itemKey: string | null;
  summary: string;
  details: Record<string, unknown> | null;
}

/** 实际变更记录：与审计事件用 operationId 关联，撤销令牌来自 storage。 */
export interface OperationRecord {
  operationId: string;
  at: string;
  item: ItemRef;
  field: string;
  /** 写前值的哈希；不保存原文。 */
  previousValueHash: string | null;
  newValueHash: string;
  undoToken: string | null;
  actor: HistoryActor;
  clientId: string | null;
  requestId: string | null;
  jobId: string | null;
}

export interface AgentActivityQuery {
  clientId: string | null;
  jobId: string | null;
  operationId: string | null;
  item: ItemRef | null;
  since: string | null;
  until: string | null;
  kinds: AuditEventKind[];
  /** 游标分页；首屏为 null。 */
  cursor: string | null;
  limit: number;
}

export interface AgentPage<T> {
  items: T[];
  nextCursor: string | null;
}

export const DEFAULT_AGENT_PAGE_SIZE = 50;
export const MAX_AGENT_PAGE_SIZE = 200;

export function normalizePageSize(limit: number | null): number {
  if (limit === null || !Number.isFinite(limit) || limit <= 0) return DEFAULT_AGENT_PAGE_SIZE;
  return Math.min(Math.trunc(limit), MAX_AGENT_PAGE_SIZE);
}

/** 配对码有效期 5 分钟；一次性使用。 */
export const PAIRING_CODE_TTL_MS = 5 * 60_000;

export interface AgentPairingCode {
  code: string;
  createdAt: string;
  expiresAt: string;
  /** 配对成功后授予的权限；不得包含 DISABLED_AGENT_PERMISSIONS。 */
  permissions: AgentPermission[];
}

export interface AgentCredentialRef {
  /** 指向系统凭据库中的条目；本契约不保存密钥本体。 */
  credentialId: string;
  clientId: string;
}

export function validatePairingPermissions(permissions: readonly AgentPermission[]): string[] {
  const issues: string[] = [];
  for (const permission of permissions) {
    if (!(AGENT_PERMISSIONS as readonly string[]).includes(permission)) {
      issues.push(`未知权限 ${permission}`);
    } else if (DISABLED_AGENT_PERMISSIONS.includes(permission)) {
      issues.push(`首版不开放权限 ${permission}`);
    }
  }
  return issues;
}

/** 结构化协议错误；不得包含内部堆栈。 */
export const AGENT_ERROR_CODES = [
  'protocol_mismatch',
  'unauthenticated',
  'unauthorized',
  'not_ready',
  'invalid_request',
  'not_found',
  'conflict',
  'rate_limited',
  'internal',
] as const;

export type AgentErrorCode = (typeof AGENT_ERROR_CODES)[number];

export interface AgentError {
  code: AgentErrorCode;
  message: string;
  retryable: boolean;
  details: Record<string, unknown> | null;
}

/** 协议版本兼容性：只比较主版本号。 */
export function isProtocolCompatible(version: string): boolean {
  const major = (value: string): string => value.split('.')[0] ?? '';
  return major(version) === major(AGENT_PROTOCOL_VERSION);
}

/**
 * 设置页与菜单贡献描述（v1.2.0）。
 *
 * 13 只导出描述符：由 11 渲染设置区块，由 12 注册菜单。
 * 这样 13 不需要触碰 `src/ui` 与根入口。
 */
export interface UiSettingOption {
  value: string;
  label: string;
}

export interface UiSettingField {
  key: string;
  label: string;
  type: 'boolean' | 'string' | 'number' | 'select' | 'secret-ref';
  options: UiSettingOption[];
  defaultValue: string | number | boolean | null;
  help: string | null;
}

export interface UiSettingsSectionContribution {
  id: string;
  moduleId: string;
  title: string;
  description: string | null;
  fields: UiSettingField[];
}

export type UiMenuContext = 'item' | 'collection' | 'tools';

export interface UiMenuItemContribution {
  id: string;
  label: string;
  contexts: UiMenuContext[];
  order: number;
  enabled: boolean;
}

export interface UiContribution {
  moduleId: string;
  menuItems: UiMenuItemContribution[];
  settingsSections: UiSettingsSectionContribution[];
}

/**
 * Agent 能力面。由 13 实现，12 在启动时接线到本机 HTTP / MCP。
 *
 * 所有数据返回沿用 `ProviderResult`，使"未就绪""未找到""失败"与业务模块一致。
 */
export interface AgentSurface {
  getAffiliations(
    client: AgentClientIdentity,
    refs: ItemRef[],
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentPage<AgentAffiliationView>>>;
  capabilities(client: AgentClientIdentity, ctx: import('./jobs.js').JobContext): Promise<AgentCapabilities>;
  getSelection(
    client: AgentClientIdentity,
    snapshotId: string | null,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<SelectionSnapshot>>;
  searchItems(
    client: AgentClientIdentity,
    query: { text: string | null; collection: CollectionRef | null; missingField: string | null; limit: number },
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentPage<ItemRef>>>;
  getItems(
    client: AgentClientIdentity,
    refs: ItemRef[],
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentPage<{ item: ItemRef; title: string; doi: string | null }>>>;
  /** 只读：读取已生成的简记（含用户编辑版与 remark），不触发生成。 */
  getNote(
    client: AgentClientIdentity,
    refs: ItemRef[],
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentPage<AgentNoteView>>>;
  /** 只读：完整条目字段 + 插件附加信息。 */
  getItemDetails(
    client: AgentClientIdentity,
    refs: ItemRef[],
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentPage<AgentItemDetail>>>;
  /** 只读：列出文库中的收藏夹（含层级与成员数）。 */
  listCollections(
    client: AgentClientIdentity,
    libraryId: number | null,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentPage<AgentCollectionView>>>;
  /** 只读：已保存的引文网络；未缓存时返回 not_found，不自行抓取。 */
  getCitationNetwork(
    client: AgentClientIdentity,
    item: ItemRef,
    direction: AgentCitationDirection,
    limit: number,
    cursor: string | null,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentCitationNetworkView>>;
  /** 只读：插件推荐服务的结果；不自动加入文库。 */
  recommendItems(
    client: AgentClientIdentity,
    request: AgentRecommendationRequest,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentPage<AgentRecommendationView>>>;
  /** 写入：把文献加入收藏夹（已有条目只加成员关系，新身份才建条目）。 */
  addToCollection(
    client: AgentClientIdentity,
    request: AgentCollectionAddRequest,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentCollectionAddResult>>;
  /** 写入：批量把条目移出收藏夹（不删除条目本身）。 */
  removeFromCollection(
    client: AgentClientIdentity,
    request: AgentCollectionRemoveRequest,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentCollectionRemoveResult>>;
  /** 写入：回填书目字段（只填空值，修复瘦条目）。 */
  refreshItemMetadata(
    client: AgentClientIdentity,
    items: ItemRef[],
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentMetadataRepairEntry[]>>;
  startEnrichment(
    client: AgentClientIdentity,
    request: AgentEnrichmentRequest,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentEnrichmentAccepted>>;
  getJob(
    client: AgentClientIdentity,
    jobId: string,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentJobView>>;
  cancelJob(
    client: AgentClientIdentity,
    jobId: string,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentJobView>>;
  retryFailed(
    client: AgentClientIdentity,
    jobId: string,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentEnrichmentAccepted>>;
  queryActivity(
    client: AgentClientIdentity,
    query: AgentActivityQuery,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentPage<AuditEvent>>>;
  getChanges(
    client: AgentClientIdentity,
    query: AgentActivityQuery,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentPage<OperationRecord>>>;
}

/** 权限检查：缺权限时返回可展示的错误，不做隐式放行。 */
export function checkPermission(client: AgentClientIdentity, required: AgentPermission): AgentError | null {
  if (client.revokedAt) {
    return { code: 'unauthenticated', message: '该客户端凭据已撤销，请重新配对', retryable: false, details: null };
  }
  if (!client.permissions.includes(required)) {
    return {
      code: 'unauthorized',
      message: `缺少权限 ${required}`,
      retryable: false,
      details: { required, granted: client.permissions },
    };
  }
  return null;
}

/** 幂等键：clientId + instanceId + requestId；同键不同内容应报冲突。 */
export function agentIdempotencyKey(clientId: string, instanceId: string, requestId: string): string {
  return `agent:${clientId}:${instanceId}:${requestId}`;
}

/** 请求内容指纹，用于"同键不同内容"判定。 */
export function enrichmentRequestFingerprint(request: AgentEnrichmentRequest): string {
  const items = (request.items ?? []).map((ref) => `${ref.libraryId}/${ref.itemKey}`).sort();
  return JSON.stringify({
    snapshotId: request.snapshotId,
    items,
    fields: [...request.fields].sort(),
    strategy: request.strategy,
    dryRun: request.dryRun,
  });
}

/* ------------------------------------------------------------------ *
 * v1.6.0 增补：完整条目数据、收藏夹、引文网络、推荐与加入收藏夹
 *
 * 这些能力都读的是 Zotero 与插件的既有数据，不另建第二份真相：
 * - 条目字段来自 Zotero 本身（libraryId + itemKey 定位）；
 * - 插件附加信息（简记、关键词、机构、指标、引文计数）来自插件存储；
 * - 引文网络与推荐复用插件已保存的图与推荐服务，未抓取时明确返回未缓存。
 * ------------------------------------------------------------------ */

/** 作者/编者等责任者；结构照抄 Zotero creators，不做姓名合并或猜测。 */
export interface AgentCreator {
  creatorType: string | null;
  firstName: string | null;
  lastName: string | null;
  /** 单字段姓名（如团体作者）；没有时用 firstName/lastName。 */
  name: string | null;
}

/**
 * 插件附加信息。
 *
 * 每个字段都带"有没有"的显式标记，避免外部 AI 把"插件没生成"误读成"论文没有"。
 */
export interface AgentItemExtras {
  /** 摘要字符数；0 表示条目没有摘要。 */
  abstractCharacters: number;
  /** 简记一句话；没有简记或没有一句话时为 null。 */
  note: string | null;
  hasNote: boolean;
  /** 作者关键词（插件不生成 AI 关键词）。 */
  keywords: string[];
  affiliationInstitutionCount: number;
  affiliationCountryCount: number;
  /** 期刊指标（来自插件缓存）；没有缓存记录时为 null。 */
  metrics: {
    impactFactor: number | null;
    quartile: string | null;
    top: boolean | null;
    /** 缓存里最新一条指标的抓取时间。 */
    updatedAt: string | null;
  } | null;
  /** 引文计数（参考文献 / 被引）；没有缓存时对应字段为 null。 */
  citations: { citing: number | null; references: number | null } | null;
}

/** 完整条目视图：Zotero 原始字段 + 插件附加信息。 */
export interface AgentItemDetail {
  item: ItemRef;
  itemType: string;
  title: string | null;
  doi: string | null;
  year: number | null;
  journal: { title: string | null; issn: string | null } | null;
  authors: AgentCreator[];
  /** 其余 Zotero 字段原样返回（含 publicationTitle、volume、pages 等）。 */
  fields: Record<string, string | null>;
  tags: string[];
  collections: CollectionRef[];
  missing: { abstract: boolean; fulltext: boolean };
  extras: AgentItemExtras;
}

/** 收藏夹视图；`parentCollectionKey` 用于重建层级。 */
export interface AgentCollectionView {
  libraryId: number;
  collectionKey: string;
  name: string;
  parentCollectionKey: string | null;
  /** 直接成员数；无法统计时为 null（不写 0）。 */
  itemCount: number | null;
}

export type AgentCitationDirection = 'references' | 'citations';

/** 引文网络里的一个邻居；DOI 缺失时保留 unresolved，不编造标识。 */
export interface AgentCitationNeighbor {
  doi: string | null;
  title: string | null;
  year: number | null;
  journalTitle: string | null;
  unresolved: boolean;
}

/**
 * 引文网络：计数与列表分开。
 *
 * `counts` 是来源报告的总数（用于展示），`neighbors` 是已保存、去重后的列表
 * （用于推荐与后续加入收藏夹）；`coverage.exhausted=false` 表示列表尚未抓全。
 */
export interface AgentCitationNetworkView {
  item: ItemRef;
  direction: AgentCitationDirection;
  counts: Array<{ provider: string; count: number | null; fetchedAt: string }>;
  neighbors: AgentCitationNeighbor[];
  nextCursor: string | null;
  coverage: Array<{ provider: string; fetched: number; exhausted: boolean; truncatedReason: string | null }>;
  /** 已保存图的更新时间；未缓存为 null。 */
  updatedAt: string | null;
}

/** 推荐请求：只用「不在收藏夹内」模式；草稿未引用模式需要外部提供草稿清单，首版不开放。 */
export interface AgentRecommendationRequest {
  collection: CollectionRef | null;
  includeSubcollections: boolean;
  seedItems: ItemRef[];
  maxCandidates: number;
}

export interface AgentRecommendationView {
  work: { doi: string | null; title: string | null; year: number | null; journalTitle: string | null };
  /** 已在库中时给出条目键；否则为 null。 */
  item: ItemRef | null;
  rank: number;
  score: number | null;
  reasons: string[];
  statusFlags: string[];
  missingData: string[];
}

/** 加入收藏夹：要么给已存在条目，要么给可解析的身份（DOI 优先）。 */
export interface AgentCollectionAddRequest {
  target: CollectionRef;
  item: ItemRef | null;
  doi: string | null;
  title: string | null;
}

/** 移出收藏夹请求：可批量；只解除归档关系，不删除条目本身。 */
export interface AgentCollectionRemoveRequest {
  target: CollectionRef;
  items: ItemRef[];
}

export interface AgentCollectionRemoveResult {
  /** removed：已移出；not_present：本来不在该收藏夹；denied/failed：未执行。 */
  status: 'removed' | 'not_present' | 'denied' | 'failed';
  items: ItemRef[];
  reason: string | null;
  undoToken: string | null;
}

export interface AgentCollectionAddResult {
  /** 与 storage 的 ItemAddStatus 对齐；`failed` 时 reason 必有。 */
  status: 'created' | 'linked_existing' | 'already_present' | 'denied' | 'failed';
  item: ItemRef | null;
  reason: string | null;
  undoToken: string | null;
}

/** 由 12 注入的目录读取端口；全部只读，不得写入文库。 */
export interface AgentCatalogPort {
  details(refs: ItemRef[], ctx: import('./jobs.js').JobContext): Promise<ProviderResult<AgentItemDetail[]>>;
  collections(libraryId: number | null, ctx: import('./jobs.js').JobContext): Promise<ProviderResult<AgentCollectionView[]>>;
  citationNetwork(
    item: ItemRef,
    direction: AgentCitationDirection,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<Omit<AgentCitationNetworkView, 'nextCursor'>>>;
  recommend(
    request: AgentRecommendationRequest,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentRecommendationView[]>>;
}

/** 回填结果：只填了哪些、跳过了哪些（跳过=原本已有值，不是失败）。 */
export interface AgentMetadataRepairEntry {
  item: ItemRef;
  ok: boolean;
  writtenFields: string[];
  writtenCreators: number;
  skippedFields: string[];
  reason: string | null;
}

/**
 * 书目字段回填端口。
 *
 * 用途：修复通过 DOI 新建时只写了 `title + DOI` 的"瘦条目"。
 * 只写空值；已有内容一律跳过，因此可以整批安全执行。
 */
export interface AgentMetadataPort {
  repair(items: ItemRef[], ctx: import('./jobs.js').JobContext): Promise<ProviderResult<AgentMetadataRepairEntry[]>>;
}

/** 由 12 注入的收藏夹写入端口；必须走 storage 的统一写入与撤销。 */
export interface AgentCollectionWritePort {
  add(
    request: AgentCollectionAddRequest,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentCollectionAddResult>>;
  /** 批量移出收藏夹（不删除条目）。 */
  remove(
    request: AgentCollectionRemoveRequest,
    ctx: import('./jobs.js').JobContext,
  ): Promise<ProviderResult<AgentCollectionRemoveResult>>;
}
