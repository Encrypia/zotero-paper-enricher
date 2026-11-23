import type {
  AgentActivityQuery,
  AgentClientIdentity,
  AgentEnrichmentField,
  AgentJobItemResult,
  AgentPage,
  AgentPermission,
  AuditEvent,
  OperationRecord,
  UiContribution,
} from '../contracts/agent.js';
import type { ProviderError } from '../contracts/errors.js';
import type { CollectionRef, ItemRef } from '../contracts/identity.js';
import type { JobContext, JobProgress } from '../contracts/jobs.js';
import type { JobLogger } from '../contracts/logging.js';
import type { ProviderResult } from '../contracts/results.js';
import type { OutcomeStatus } from '../contracts/status.js';
import type { HistoryActor } from '../contracts/storage.js';

/**
 * 13-agent 的注入端口。
 *
 * 本模块只实现协议、鉴权、快照、任务转发与审计编排；文库读写、补缺业务、
 * 审计持久化与凭据存储都由其它模块/12 注入。端口刻意保持窄接口，
 * 避免 13 自建业务数据库或第二份审计存储。
 */

/** 非文献条目类型：笔记、附件、批注、网页快照与网页条目都不作为补缺对象。 */
export const NON_BIBLIOGRAPHIC_ITEM_TYPES: readonly string[] = [
  'note',
  'attachment',
  'annotation',
  'webpage',
  'snapshot',
];

export interface AgentItemMissing {
  abstract: boolean;
  fulltext: boolean;
}

/**
 * 文库条目的只读视图。
 *
 * `placeholder` 由文库适配器判定（插件自己创建的占位条目），13 只负责按标记排除；
 * `parentItemKey` 非空表示这是附件/笔记等子条目，禁止提升为父文献。
 */
export interface AgentLibraryEntry {
  item: ItemRef;
  itemType: string;
  title: string | null;
  doi: string | null;
  deleted: boolean;
  parentItemKey: string | null;
  feed: boolean;
  placeholder: boolean;
  collections: CollectionRef[];
  missing: AgentItemMissing;
}

export interface AgentSelectionResult {
  libraryId: number;
  entries: AgentLibraryEntry[];
  /** 选择版本；用于识别"用户又改了选择"。 */
  selectionVersion: string;
}

export interface AgentLibraryQuery {
  text: string | null;
  collection: CollectionRef | null;
  missingField: string | null;
  /** 跳过条目数（游标分页）。 */
  offset: number;
  /** 期望返回上限；适配器应尽量返回 limit + 1 条以便判断是否还有下一页。 */
  limit: number;
}

/** 只读文库端口。实现方负责访问 Zotero 本地 API / 文库；13 不直接读写文库。 */
export interface AgentLibraryPort {
  listSelection(ctx: JobContext): Promise<ProviderResult<AgentSelectionResult>>;
  search(query: AgentLibraryQuery, ctx: JobContext): Promise<ProviderResult<AgentLibraryEntry[]>>;
  get(refs: ItemRef[], ctx: JobContext): Promise<ProviderResult<AgentLibraryEntry[]>>;
}

export interface AgentEnrichmentAttempt {
  provider: string;
  status: OutcomeStatus;
  error: ProviderError | null;
  note: string | null;
}

/** 一次成功写入留下的最小事实；13 据此生成 OperationRecord（只存哈希，不存正文）。 */
export interface AgentEnrichmentOperation {
  field: string;
  previousValue: string | null;
  newValue: string;
  undoToken: string | null;
}

export interface AgentEnrichmentItemOutcome {
  status: OutcomeStatus;
  provider: string | null;
  errors: ProviderError[];
  note: string | null;
  attempts: AgentEnrichmentAttempt[];
  operations: AgentEnrichmentOperation[];
}

export interface AgentEnrichmentItemRequest {
  item: ItemRef;
  fields: AgentEnrichmentField[];
}

/**
 * 补缺端口（由 03/04 + 12 提供）。
 *
 * 唯一策略是 `fill_missing`：端口实现必须在写入前重查当前值，
 * 只填空字段，不覆盖已有值，也不删除条目或附件。
 */
export interface AgentEnrichmentPort {
  supportedFields(): AgentEnrichmentField[];
  enrichItem(request: AgentEnrichmentItemRequest, ctx: JobContext): Promise<AgentEnrichmentItemOutcome>;
}

export type AgentJobKind = 'enrichment' | 'retry' | 'dry_run';

/** 任务记录：13 的编排状态，不是审计存储。 */
export interface AgentJobRecord {
  jobId: string;
  clientId: string;
  instanceId: string;
  requestId: string | null;
  idempotencyKey: string;
  fingerprint: string;
  kind: AgentJobKind;
  fields: AgentEnrichmentField[];
  items: AgentJobItemResult[];
  status: OutcomeStatus;
  progress: JobProgress;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  dryRun: boolean;
  skippedCount: number;
  interruption: { reason: string; at: string } | null;
  sourceJobId: string | null;
  /** 审计不可用但仍继续时的标记（用户显式跳过审计）。 */
  auditDegraded: boolean;
}

export interface AgentJobStore {
  save(record: AgentJobRecord): Promise<void>;
  get(jobId: string): Promise<AgentJobRecord | null>;
  /** 返回该幂等键下**最近创建**的一条记录（幂等记录过期后新旧记录会共存）。 */
  findByKey(idempotencyKey: string): Promise<AgentJobRecord | null>;
  list(): Promise<AgentJobRecord[]>;
}

/**
 * 审计存储端口。
 *
 * 必须是用户界面读取的同一份数据（由 12 用 storage 的 history/变更记录实现）；
 * 13 **不提供**第二份审计存储实现。
 */
export interface AgentActivityStore {
  appendEvent(event: AuditEvent): Promise<void>;
  appendOperation(operation: OperationRecord): Promise<void>;
  queryEvents(query: AgentActivityQuery, ctx?: JobContext): Promise<AgentPage<AuditEvent>>;
  queryOperations(query: AgentActivityQuery, ctx?: JobContext): Promise<AgentPage<OperationRecord>>;
}

/** 已配对客户端的元数据（不含密钥本体）。 */
export interface AgentClientStore {
  save(identity: AgentClientIdentity): Promise<void>;
  get(clientId: string): Promise<AgentClientIdentity | null>;
  list(): Promise<AgentClientIdentity[]>;
}

/**
 * 凭据存储端口：只保存/读取密钥本体，键为 clientId。
 *
 * 实现方必须用系统凭据库，不可用时退化为插件数据目录内独立文件；
 * 密钥不得进入 prefs、日志、导出或本模块的任何返回值（配对返回一次除外）。
 */
export interface AgentCredentialVault {
  put(clientId: string, secret: string): Promise<void>;
  resolve(clientId: string): Promise<string | null>;
  remove(clientId: string): Promise<void>;
  list(): Promise<string[]>;
}

export interface AgentReadiness {
  ready: boolean;
  reason: string | null;
}

export type AuditOnFailure = 'block' | 'report_and_continue';

export interface AgentLimits {
  /** 单次补缺请求允许的最大条目数。 */
  maxItemsPerRequest: number;
  /** 单次 get_items 允许的最大条目数。 */
  maxItemsPerLookup: number;
  /** 选择快照有效期。 */
  selectionSnapshotTtlMs: number;
  /** 幂等记录保留时间。 */
  idempotencyTtlMs: number;
  /** 审计保留天数（仅用于向客户端声明，不负责清理）。 */
  auditRetentionDays: number;
}

export const DEFAULT_AGENT_LIMITS: AgentLimits = {
  maxItemsPerRequest: 200,
  maxItemsPerLookup: 100,
  selectionSnapshotTtlMs: 10 * 60_000,
  idempotencyTtlMs: 24 * 60 * 60_000,
  auditRetentionDays: 90,
};

export interface AgentRateLimitConfig {
  /** 每分钟允许的请求数。 */
  requestsPerMinute: number;
  /** 允许的突发请求数。 */
  burst: number;
}

export interface AgentSurfaceOptions {
  /** Zotero 实例标识；跨实例不得混用快照与任务。 */
  instanceId: string;
  pluginVersion: string;
  contractsVersion: string;
  /** 协议版本；默认取契约中的 AGENT_PROTOCOL_VERSION。 */
  protocolVersion?: string;
  library?: AgentLibraryPort;
  enrichment?: AgentEnrichmentPort;
  jobs: AgentJobStore;
  activity: AgentActivityStore;
  clients: AgentClientStore;
  credentials: AgentCredentialVault;
  /** 只读：简记与关键词（v1.3.0）。缺省时两个读取工具返回 not_found。 */
  content?: import('../contracts/agent.js').AgentContentReader;
  /** 只读：完整条目、收藏夹、引文网络与推荐（v1.6.0）。缺省时相关工具标为不可用。 */
  catalog?: import('../contracts/agent.js').AgentCatalogPort;
  /** 写入：加入收藏夹（v1.6.0）。缺省时 add_to_collection 标为不可用。 */
  collectionWriter?: import('../contracts/agent.js').AgentCollectionWritePort;
  /** 书目字段回填（修复瘦条目）。缺省时 refresh_item_metadata 标为不可用。 */
  metadataRepair?: import('../contracts/agent.js').AgentMetadataPort;
  logger: JobLogger;
  now?: () => string;
  /** 复用 core 的队列（取消/限速/幂等）；缺省时本模块自建一个串行队列。 */
  queue?: import('../core/index.js').JobQueue;
  rateLimiter?: import('../core/index.js').RateLimiter;
  readiness?: () => AgentReadiness | Promise<AgentReadiness>;
  /** 审计写入失败策略；只有用户界面可以切到 `report_and_continue`。 */
  auditOnFailure?: AuditOnFailure;
  limits?: Partial<AgentLimits>;
}

export interface AgentAuditEventInput {
  actor: HistoryActor;
  clientId: string | null;
  requestId: string | null;
  jobId: string | null;
  operationId: string | null;
  kind: AuditEvent['kind'];
  libraryId: number | null;
  itemKey: string | null;
  summary: string;
  details: Record<string, unknown> | null;
}

export interface AgentAuditRecorder {
  record(input: AgentAuditEventInput): Promise<AuditEvent>;
  recordOperation(
    input: Omit<OperationRecord, 'operationId' | 'at'> & { operationId?: string | null; at?: string | null },
  ): Promise<OperationRecord>;
}

export interface AgentPairResult {
  ok: boolean;
  client: AgentClientIdentity | null;
  /** 仅在配对成功时返回一次；实现方不得再次返回或记录该值。 */
  token: string | null;
  error: import('../contracts/agent.js').AgentError | null;
}

export interface AgentAuthenticator {
  createPairingCode(grant?: { permissions?: readonly AgentPermission[] }): import('../contracts/agent.js').AgentPairingCode;
  pair(input: { code: string; displayName: string | null }): Promise<AgentPairResult>;
  authenticate(token: string | null): Promise<AgentClientIdentity | null>;
  revoke(clientId: string): Promise<AgentClientIdentity | null>;
  listClients(): Promise<AgentClientIdentity[]>;
  /** 遗留未使用的配对码数量（诊断用，不含码值）。 */
  pendingPairingCodeCount(): number;
}

export interface AgentJobExecutor {
  start(record: AgentJobRecord, labels: ReadonlyMap<string, string>): void;
  cancel(record: AgentJobRecord, reason: string): Promise<AgentJobRecord>;
  isActive(jobId: string): boolean;
  whenIdle(): Promise<void>;
}

export interface AgentRuntimeConfig {
  instanceId: string;
  pluginVersion: string;
  protocolVersion: string;
  contractsVersion: string;
  limits: AgentLimits;
  auditOnFailure: AuditOnFailure;
}

export interface AgentRuntime {
  surface: import('./surface.js').AgentRuntimeSurface;
  auth: AgentAuthenticator;
  jobs: AgentJobStore;
  activity: AgentActivityStore;
  config: AgentRuntimeConfig;
  contribution: UiContribution;
  /** 进程启动后调用：把上次未结束的任务标为 cancelled/process_restart，不自动续跑。 */
  recoverInterruptedJobs(at?: string): Promise<AgentJobRecord[]>;
  /** 等待本进程内所有后台补缺任务结束（测试与优雅关闭使用）。 */
  whenIdle(): Promise<void>;
  createContext(jobId: string, signal?: AbortSignal): JobContext;
}
