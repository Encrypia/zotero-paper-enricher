import type {
  AgentCapabilities,
  AgentClientIdentity,
  AgentEnrichmentAccepted,
  AgentEnrichmentRequest,
  AgentJobItemResult,
  AgentJobView,
  AgentNoteView,
  AgentPage,
  AgentPermission,
  AgentSurface,
  AgentToolName,
  AgentToolStatus,
  AuditEvent,
  OperationRecord,
  SelectionSnapshot,
} from '../contracts/agent.js';
import {
  AGENT_PROTOCOL_VERSION,
  AGENT_TOOL_NAMES,
  agentIdempotencyKey,
  checkPermission,
  enrichmentRequestFingerprint,
  normalizePageSize,
} from '../contracts/agent.js';
import { createProviderError } from '../contracts/errors.js';
import type { CollectionRef, ItemRef } from '../contracts/identity.js';
import type { JobContext, JobProgress } from '../contracts/jobs.js';
import type { ProviderResult } from '../contracts/results.js';
import { failed, notFound, partial, succeeded } from '../contracts/results.js';
import { createProvenance } from '../contracts/provenance.js';
import { isTerminalStatus } from '../contracts/status.js';
import { createJobQueue, type JobQueue } from '../core/index.js';
import { createAuditRecorder } from './activity.js';
import {
  AgentRequestError,
  assertAgentAllowed,
  conflict,
  invalidRequest,
  notFoundRequest,
  notReady,
  providerErrorToAgentError,
  toAgentError,
  unauthorized,
} from './errors.js';
import { randomId } from './ids.js';
import {
  createAgentJobExecutor,
  jobStatusFor,
  progressFor,
  recoverInterruptedJobs,
  retryableFailedCount,
  toAgentJobView,
} from './jobs.js';
import { createAgentAuthenticator } from './pairing.js';
import { createSelectionSnapshotStore, filterBibliographicEntries } from './selection.js';
import { AGENT_TOOL_DEFINITIONS, type AgentToolDefinition } from './tools.js';
import {
  DEFAULT_AGENT_LIMITS,
  type AgentJobExecutor,
  type AgentJobRecord,
  type AgentLibraryEntry,
  type AgentRuntime,
  type AgentRuntimeConfig,
  type AgentSurfaceOptions,
} from './types.js';
import { createAgentUiContribution } from './ui.js';
import { createMaterialReader } from './material.js';
import { createAgentCatalogReader } from './catalog.js';
import { createAffiliationReader } from './affiliations.js';
import { cursorFilterHash, decodeCursor, encodeCursor } from './validation.js';

/**
 * Agent 能力面实现。
 *
 * 只做协议适配、鉴权、快照、任务转发与审计；业务能力全部来自注入端口：
 * - 文库只读（`AgentLibraryPort`）→ 选择快照、检索、按标识读取；
 * - 补缺（`AgentEnrichmentPort`）→ 由 03/04 与 12 接线，唯一策略 `fill_missing`；
 * - 审计（`AgentActivityStore`）→ 与用户界面共用同一份数据；
 * - 凭据（`AgentCredentialVault`）→ 系统凭据库或其认可的退化文件。
 *
 * 本文件不读写 Zotero 文库、不发网络请求、不持久化审计。
 */

const READ_TOOLS: ReadonlySet<string> = new Set([
  'get_capabilities',
  'get_selection',
  'search_items',
  'get_items',
  'get_affiliations',
  'get_item_details',
  'list_collections',
  'get_citation_network',
  'recommend_items',
  'get_job',
  'query_activity',
  'get_changes',
]);

/** 引文网络单页上限：再大也只是把整张图塞进上下文。 */
const MAX_CITATION_NEIGHBORS = 200;

const TOOL_REQUIRED_PERMISSIONS: Readonly<Record<string, AgentPermission[]>> = {
  get_capabilities: [],
  get_selection: ['read'],
  search_items: ['read'],
  get_items: ['read'],
  get_note: ['read'],
  get_affiliations: ['read'],
  get_item_details: ['read'],
  list_collections: ['read'],
  get_citation_network: ['read'],
  recommend_items: ['read'],
  add_to_collection: ['write_collection'],
  remove_from_collection: ['write_collection'],
  refresh_item_metadata: ['fill_missing'],
  start_enrichment: ['read', 'fill_missing'],
  get_job: ['read'],
  cancel_job: ['read'],
  retry_failed: ['read', 'fill_missing'],
  query_activity: ['read'],
  get_changes: ['read'],
  get_abstract: ['read'],
  get_text_chunks: ['read'],
  revert_operation: ['revert'],
};

export interface AgentSearchPageQuery {
  text: string | null;
  collection: CollectionRef | null;
  missingField: string | null;
  limit: number;
  cursor: string | null;
}

/** 在契约 `AgentSurface` 之上补充游标分页；12 只按契约使用即可。 */
export interface AgentRuntimeSurface extends AgentSurface {
  getAbstract: ReturnType<typeof createMaterialReader>['getAbstract'];
  getTextChunks: ReturnType<typeof createMaterialReader>['getTextChunks'];
  searchItemsPage(
    client: AgentClientIdentity,
    query: AgentSearchPageQuery,
    ctx: JobContext,
  ): Promise<ProviderResult<AgentPage<ItemRef>>>;
}

function toFailure<T>(result: ProviderResult<unknown>, note: string): ProviderResult<T> {
  if (result.status === 'failed' && result.error) return failed<T>(result.error, result.attempts);
  if (result.status === 'cancelled') return failed<T>(
    createProviderError({ message: '上游请求已取消', provider: 'paper-enricher-local' }),
    result.attempts,
  );
  if (result.status === 'not_found') return notFound<T>(result.attempts, result.note);
  const error = createProviderError({
    message: result.note ?? note,
    provider: 'paper-enricher-local',
  });
  return failed<T>(error, result.attempts);
}

function requirePort<T>(port: T | undefined, name: string): T {
  if (!port) throw notReady(`未接线${name}，该能力暂不可用`, { capability: name });
  return port;
}

function isMissingFieldUsage(field: string, entry: AgentLibraryEntry): boolean {
  switch (field) {
    case 'abstract':
      return entry.missing.abstract;
    case 'fulltext':
      return entry.missing.fulltext;
    case 'doi':
      return entry.doi === null;
    case 'title':
      return entry.title === null || entry.title.trim() === '';
    case 'year':
      return false;
    default:
      return true;
  }
}

function describeTool(
  definition: AgentToolDefinition,
  client: AgentClientIdentity,
  readiness: { ready: boolean; reason: string | null },
  supportedFields: readonly string[],
): AgentToolStatus {
  const requiredPermissions = TOOL_REQUIRED_PERMISSIONS[definition.name] ?? [];
  let reason: string | null = null;
  if (!definition.implemented) reason = '首版未实现，等待后续版本（能力发现中显式标为不可用）';
  else if (!readiness.ready) reason = readiness.reason ?? '插件未就绪';
  else {
    const missingPermission = requiredPermissions.find(
      (permission) => !client.permissions.includes(permission),
    );
    if (missingPermission) reason = `缺少权限 ${missingPermission}`;
    else if (
      (definition.name === 'start_enrichment' || definition.name === 'retry_failed') &&
      supportedFields.length === 0
    ) {
      reason = '补缺通道未声明任何可处理字段';
    }
  }
  return {
    name: definition.name,
    available: reason === null,
    unavailableReason: reason,
    requiredPermissions,
  };
}

export function createAgentRuntime(options: AgentSurfaceOptions): AgentRuntime {
  const now = options.now ?? (() => new Date().toISOString());
  const limits = { ...DEFAULT_AGENT_LIMITS, ...(options.limits ?? {}) };
  const auditOnFailure = options.auditOnFailure ?? 'block';
  const protocolVersion = options.protocolVersion ?? AGENT_PROTOCOL_VERSION;
  const logger = options.logger;
  const config: AgentRuntimeConfig = {
    instanceId: options.instanceId,
    pluginVersion: options.pluginVersion,
    protocolVersion,
    contractsVersion: options.contractsVersion,
    limits,
    auditOnFailure,
  };

  const queue: JobQueue =
    options.queue ??
    createJobQueue({
      logger: logger.child('queue'),
      now,
      rateLimiter: options.rateLimiter,
    });

  const activity = createAuditRecorder({
    store: options.activity,
    instanceId: options.instanceId,
    logger,
    now,
  });

  const snapshots = createSelectionSnapshotStore({
    instanceId: options.instanceId,
    now,
    ttlMs: limits.selectionSnapshotTtlMs,
  });

  const auth = createAgentAuthenticator({
    clients: options.clients,
    credentials: options.credentials,
    logger,
    now,
  });

  const executor: AgentJobExecutor | null = options.enrichment
    ? createAgentJobExecutor({
        enrichment: options.enrichment,
        jobs: options.jobs,
        activity,
        logger,
        queue,
        instanceId: options.instanceId,
        now,
      })
    : null;

  const provenance = () =>
    createProvenance({ provider: 'paper-enricher-local', fetchedAt: now(), method: 'local' });

  const createContext = (jobId: string, signal?: AbortSignal): JobContext => ({
    jobId,
    signal: signal ?? new AbortController().signal,
    logger: logger.child('agent'),
    now,
    reportProgress(): void {
      /* Agent 请求不暴露逐条进度；进度以任务记录为准 */
    },
  });

  const auditSafely = async (
    client: AgentClientIdentity,
    input: {
      kind: AuditEvent['kind'];
      requestId?: string | null;
      jobId?: string | null;
      operationId?: string | null;
      item?: ItemRef | null;
      summary: string;
      details?: Record<string, unknown> | null;
    },
  ): Promise<boolean> => {
    try {
      await activity.record({
        actor: 'agent',
        clientId: client.clientId,
        requestId: input.requestId ?? null,
        jobId: input.jobId ?? null,
        operationId: input.operationId ?? null,
        kind: input.kind,
        libraryId: input.item?.libraryId ?? null,
        itemKey: input.item?.itemKey ?? null,
        summary: input.summary,
        details: input.details ?? null,
      });
      return true;
    } catch (error) {
      logger.warn('审计写入失败（只读调用继续返回）', {
        kind: input.kind,
        reason: toAgentError(error).message,
      });
      return false;
    }
  };

  const auditOrBlock = async (
    client: AgentClientIdentity,
    input: {
      kind: AuditEvent['kind'];
      requestId?: string | null;
      jobId?: string | null;
      item?: ItemRef | null;
      summary: string;
      details?: Record<string, unknown> | null;
    },
  ): Promise<void> => {
    try {
      await activity.record({
        actor: 'agent',
        clientId: client.clientId,
        requestId: input.requestId ?? null,
        jobId: input.jobId ?? null,
        operationId: null,
        kind: input.kind,
        libraryId: input.item?.libraryId ?? null,
        itemKey: input.item?.itemKey ?? null,
        summary: input.summary,
        details: input.details ?? null,
      });
      return;
    } catch (error) {
      logger.error('审计前置记录失败', { kind: input.kind, reason: toAgentError(error).message });
      if (auditOnFailure === 'block') {
        throw new AgentRequestError({
          code: 'internal',
          message: '审计记录不可写，已阻止新的写入任务；用户可在界面显式选择"跳过审计继续"',
          retryable: true,
          details: {
            audit: 'unavailable',
            canContinueWithUserApproval: true,
            auditOnFailure,
          },
        });
      }
    }
  };

  const readiness = async (): Promise<{ ready: boolean; reason: string | null }> => {
    if (options.readiness) return options.readiness();
    const missing: string[] = [];
    if (!options.library) missing.push('文库只读通道');
    if (!options.enrichment) missing.push('补缺任务通道');
    return missing.length === 0
      ? { ready: true, reason: null }
      : { ready: false, reason: `未接线：${missing.join('、')}` };
  };

  const supportedFields = (): string[] =>
    options.enrichment ? options.enrichment.supportedFields() : [];

  const loadOwnJob = async (client: AgentClientIdentity, jobId: string): Promise<AgentJobRecord> => {
    if (!jobId || jobId.length > 128) throw invalidRequest('jobId 无效');
    const record = await options.jobs.get(jobId);
    if (!record || record.clientId !== client.clientId || record.instanceId !== config.instanceId) {
      throw notFoundRequest('任务不存在或不属于当前客户端', { jobId });
    }
    return record;
  };

  const acceptedFrom = (record: AgentJobRecord): AgentEnrichmentAccepted => ({
    jobId: record.jobId,
    acceptedAt: record.createdAt,
    itemCount: record.items.length,
    dryRun: record.dryRun,
    skippedCount: record.skippedCount,
  });

  const buildRecord = (input: {
    client: AgentClientIdentity;
    requestId: string | null;
    idempotencyKey: string;
    fingerprint: string;
    kind: AgentJobRecord['kind'];
    fields: AgentEnrichmentRequest['fields'];
    items: AgentJobItemResult[];
    dryRun: boolean;
    skippedCount: number;
    sourceJobId: string | null;
  }): AgentJobRecord => {
    const createdAt = now();
    const progress: JobProgress = progressFor(input.items);
    return {
      jobId: `job-${randomId(16)}`,
      clientId: input.client.clientId,
      instanceId: config.instanceId,
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey,
      fingerprint: input.fingerprint,
      kind: input.kind,
      fields: input.fields,
      items: input.items,
      status: input.dryRun ? 'success' : 'not_requested',
      progress,
      createdAt,
      startedAt: null,
      finishedAt: input.dryRun ? createdAt : null,
      dryRun: input.dryRun,
      skippedCount: input.skippedCount,
      interruption: null,
      sourceJobId: input.sourceJobId,
      auditDegraded: false,
    };
  };

  const existingByKey = async (key: string): Promise<AgentJobRecord | null> => {
    const record = await options.jobs.findByKey(key);
    if (!record) return null;
    const age = Date.parse(now()) - Date.parse(record.createdAt);
    if (!Number.isFinite(age) || age > limits.idempotencyTtlMs) return null;
    return record;
  };

  interface ResolvedScope {
    items: AgentJobItemResult[];
    skippedCount: number;
    labels: Map<string, string>;
  }

  const resolveExplicitItems = async (
    refs: ItemRef[],
    fields: AgentEnrichmentRequest['fields'],
    ctx: JobContext,
  ): Promise<ResolvedScope> => {
    if (refs.length > limits.maxItemsPerRequest) {
      throw invalidRequest(`单次补缺最多 ${limits.maxItemsPerRequest} 个条目`);
    }
    const library = requirePort(options.library, '文库只读通道');
    const result = await library.get(refs, ctx);
    if (result.status !== 'success' || !result.value) {
      const failure = toFailure<AgentLibraryEntry[]>(result, '读取条目失败');
      if (failure.error) throw new AgentRequestError(providerErrorToAgentError(failure.error));
      throw notReady('读取条目失败，请稍后重试');
    }
    const byKey = new Map(
      result.value.map((entry) => [`${entry.item.libraryId}/${entry.item.itemKey}`, entry]),
    );
    const items: AgentJobItemResult[] = [];
    const labels = new Map<string, string>();
    let skippedCount = 0;

    for (const ref of refs) {
      const entry = byKey.get(`${ref.libraryId}/${ref.itemKey}`);
      const filtered = entry ? filterBibliographicEntries([entry], ref.libraryId).items : [];
      if (!entry || filtered.length === 0) {
        skippedCount += 1;
        continue;
      }
      labels.set(`${ref.libraryId}/${ref.itemKey}`, entry.title ?? ref.itemKey);
      const needed = fields.filter((field) => isMissingFieldUsage(field, entry));
      if (needed.length === 0) {
        skippedCount += 1;
        items.push({
          item: ref,
          status: 'success',
          provider: null,
          errors: [],
          note: '已有对应字段，按 fill_missing 策略保留',
        });
        continue;
      }
      items.push({ item: ref, status: 'not_requested', provider: null, errors: [], note: null });
    }

    return { items, skippedCount, labels };
  };

  const resolveSnapshotItems = (snapshotId: string): ResolvedScope => {
    const lookup = snapshots.get(snapshotId);
    if (lookup.status === 'missing') {
      throw notFoundRequest('选择快照不存在或已被清理，请重新获取选择', { snapshotId });
    }
    if (lookup.status === 'expired') {
      throw notFoundRequest('选择快照已过期（10 分钟），未重新读取当前选择，请重新获取', {
        snapshotId,
      });
    }
    if (lookup.snapshot.instanceId !== config.instanceId) {
      throw conflict('选择快照来自其他 Zotero 实例，不能用于当前实例', { snapshotId });
    }
    if (lookup.snapshot.items.length > limits.maxItemsPerRequest) {
      throw invalidRequest(
        `快照包含 ${lookup.snapshot.items.length} 条，超过单次上限 ${limits.maxItemsPerRequest}`,
      );
    }
    const items: AgentJobItemResult[] = lookup.snapshot.items.map((item) => ({
      item,
      status: 'not_requested',
      provider: null,
      errors: [],
      note: null,
    }));
    return { items, skippedCount: lookup.snapshot.ignoredCount, labels: new Map() };
  };

  const startRecord = async (record: AgentJobRecord, labels: Map<string, string>): Promise<void> => {
    if (record.dryRun) {
      await options.jobs.save(record);
      return;
    }
    if (!executor) throw notReady('未接线补缺任务通道');
    await options.jobs.save(record);
    const actionable = record.items.some((item) => !isTerminalStatus(item.status));
    if (!actionable) return;
    executor.start(record, labels);
  };

  const material = createMaterialReader({
    content: options.content,
    library: options.library,
    audit: async (client, item, details) => { await auditSafely(client, { kind: 'request_accepted', item, summary: `工具调用：${String(details.tool)}`, details }); },
  });
  const affiliation = createAffiliationReader({
    content: options.content,
    library: options.library,
    maxItems: limits.maxItemsPerLookup,
    audit: async (client, requested) => { await auditSafely(client, { kind: 'request_accepted', summary: '工具调用：get_affiliations', details: { tool: 'get_affiliations', requested } }); },
  });
  const catalog = createAgentCatalogReader({
    catalog: options.catalog,
    collectionWriter: options.collectionWriter,
    metadataRepair: options.metadataRepair,
    maxItems: limits.maxItemsPerLookup,
    maxNeighbors: MAX_CITATION_NEIGHBORS,
    audit: async (client, details) => { await auditSafely(client, { kind: 'request_accepted', summary: `工具调用：${String(details.tool)}`, details }); },
  });
  const surface: AgentRuntimeSurface = {
    ...material,
    ...affiliation,
    ...catalog,
    async capabilities(client, _ctx): Promise<AgentCapabilities> {
      assertAgentAllowed(checkPermission(client, 'read'));
      const state = await readiness();
      const fields = supportedFields();
      const tools = AGENT_TOOL_DEFINITIONS.map((definition) => {
        const tool = describeTool(definition, client, state, fields);
        if (tool.available && definition.name === 'get_affiliations' && !options.content?.readAffiliation) return { ...tool, available: false, unavailableReason: '未接线作者机构读取通道' };
        if (tool.available && ((definition.name === 'get_abstract' && !options.content?.readAbstract) || (definition.name === 'get_text_chunks' && !options.content?.readText))) {
          return { ...tool, available: false, unavailableReason: '未接线材料读取通道' };
        }
        // 目录类工具依赖 12 注入的端口；缺端口时明确标注，不让人以为"库里有但查不到"。
        if (tool.available && ['get_item_details', 'list_collections', 'get_citation_network', 'recommend_items'].includes(definition.name) && !options.catalog) {
          return { ...tool, available: false, unavailableReason: '未接线目录读取通道' };
        }
        if (tool.available && definition.name === 'add_to_collection' && !options.collectionWriter) {
          return { ...tool, available: false, unavailableReason: '未接线收藏夹写入通道' };
        }
        if (tool.available && definition.name === 'refresh_item_metadata' && !options.metadataRepair) {
          return { ...tool, available: false, unavailableReason: '未接线元数据回填通道' };
        }
        return tool;
      });
      await auditSafely(client, {
        kind: 'request_accepted',
        summary: '工具调用：get_capabilities',
        details: { tool: 'get_capabilities', ready: state.ready },
      });
      return {
        pluginVersion: options.pluginVersion,
        protocolVersion,
        contractsVersion: options.contractsVersion,
        instanceId: config.instanceId,
        ready: state.ready,
        notReadyReason: state.reason,
        tools,
        permissions: [...client.permissions],
      };
    },

    async getSelection(client, snapshotId, ctx): Promise<ProviderResult<SelectionSnapshot>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      if (snapshotId) {
        const lookup = snapshots.get(snapshotId);
        if (lookup.status === 'missing') {
          return notFound<SelectionSnapshot>([], '选择快照不存在或已被清理，请重新获取');
        }
        if (lookup.status === 'expired') {
          return notFound<SelectionSnapshot>(
            [],
            '选择快照已过期（10 分钟），未重新读取当前选择，请重新获取',
          );
        }
        if (lookup.snapshot.instanceId !== config.instanceId) {
          return failed<SelectionSnapshot>(
            createProviderError({
              message: '选择快照来自其他 Zotero 实例',
              provider: 'paper-enricher-local',
            }),
          );
        }
        await auditSafely(client, {
          kind: 'request_accepted',
          summary: '工具调用：get_selection（读取既有快照）',
          details: { tool: 'get_selection', snapshotId, itemCount: lookup.snapshot.items.length },
        });
        return succeeded(lookup.snapshot, provenance());
      }

      const library = requirePort(options.library, '文库只读通道');
      const selection = await library.listSelection(ctx);
      if (selection.status !== 'success' || !selection.value) {
        await auditSafely(client, {
          kind: 'request_rejected',
          summary: '工具调用：get_selection（无法读取当前选择）',
          details: { tool: 'get_selection', status: selection.status },
        });
        return toFailure<SelectionSnapshot>(selection, '无法读取当前选择');
      }
      const filtered = filterBibliographicEntries(
        selection.value.entries,
        selection.value.libraryId,
      );
      const snapshot = snapshots.create({
        libraryId: selection.value.libraryId,
        items: filtered.items,
        ignoredCount: filtered.ignoredCount,
        selectionVersion: selection.value.selectionVersion,
      });
      await auditSafely(client, {
        kind: 'request_accepted',
        summary: '工具调用：get_selection（新建快照）',
        details: {
          tool: 'get_selection',
          snapshotId: snapshot.snapshotId,
          itemCount: snapshot.items.length,
          ignoredCount: snapshot.ignoredCount,
        },
      });
      return succeeded(snapshot, provenance());
    },

    async searchItems(client, query, ctx): Promise<ProviderResult<AgentPage<ItemRef>>> {
      return surface.searchItemsPage(client, { ...query, cursor: null }, ctx);
    },

    async searchItemsPage(client, query, ctx): Promise<ProviderResult<AgentPage<ItemRef>>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      const library = requirePort(options.library, '文库只读通道');
      const text = query.text?.trim() ? query.text.trim() : null;
      if (text && text.length > 200) throw invalidRequest('text 最多 200 字符');
      if (query.collection) {
        if (
          query.collection.libraryId <= 0 ||
          !/^[A-Za-z0-9]{1,32}$/.test(query.collection.collectionKey)
        ) {
          throw invalidRequest('collection 参数无效');
        }
      }
      const missingField = query.missingField;
      if (
        missingField &&
        !['abstract', 'doi', 'title', 'year', 'fulltext'].includes(missingField)
      ) {
        throw invalidRequest('missingField 只支持 abstract / doi / title / year / fulltext');
      }
      const limit = normalizePageSize(query.limit);
      const filterHash = cursorFilterHash({
        text,
        collection: query.collection,
        missingField,
        tool: 'search_items',
      });
      const cursor = decodeCursor(query.cursor, filterHash);
      const result = await library.search(
        {
          text,
          collection: query.collection,
          missingField,
          offset: cursor.offset,
          limit: limit + 1,
        },
        ctx,
      );
      await auditSafely(client, {
        kind: 'request_accepted',
        summary: '工具调用：search_items',
        details: {
          tool: 'search_items',
          hasText: text !== null,
          missingField,
          offset: cursor.offset,
          limit,
        },
      });
      if (result.status !== 'success' || !result.value) {
        return toFailure<AgentPage<ItemRef>>(result, '检索失败');
      }
      const seen = new Set<string>();
      const filtered: ItemRef[] = [];
      for (const entry of result.value) {
        const kept = filterBibliographicEntries([entry], entry.item.libraryId).items[0];
        if (!kept) continue;
        const key = `${kept.libraryId}/${kept.itemKey}`;
        if (seen.has(key)) continue;
        seen.add(key);
        filtered.push(kept);
      }
      const pageItems = filtered.slice(0, limit);
      const hasMore = filtered.length > limit;
      return succeeded<AgentPage<ItemRef>>(
        {
          items: pageItems,
          nextCursor: hasMore ? encodeCursor(cursor.offset + limit, filterHash) : null,
        },
        provenance(),
        result.attempts,
      );
    },

    async getItems(
      client,
      refs,
      ctx,
    ): Promise<ProviderResult<AgentPage<{ item: ItemRef; title: string; doi: string | null }>>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      if (!Array.isArray(refs) || refs.length === 0) throw invalidRequest('refs 不能为空');
      if (refs.length > limits.maxItemsPerLookup) {
        throw invalidRequest(`refs 最多 ${limits.maxItemsPerLookup} 项`);
      }
      const library = requirePort(options.library, '文库只读通道');
      const result = await library.get(refs, ctx);
      await auditSafely(client, {
        kind: 'request_accepted',
        summary: '工具调用：get_items',
        details: { tool: 'get_items', requested: refs.length },
      });
      if (result.status !== 'success' || !result.value) {
        return toFailure<AgentPage<{ item: ItemRef; title: string; doi: string | null }>>(
          result,
          '读取条目失败',
        );
      }
      const wanted = new Set(refs.map((ref) => `${ref.libraryId}/${ref.itemKey}`));
      const rows = result.value
        .filter((entry) => wanted.has(`${entry.item.libraryId}/${entry.item.itemKey}`))
        .filter(
          (entry) => filterBibliographicEntries([entry], entry.item.libraryId).items.length > 0,
        )
        .map((entry) => ({
          item: { libraryId: entry.item.libraryId, itemKey: entry.item.itemKey },
          title: entry.title ?? '',
          doi: entry.doi,
        }));
      const page: AgentPage<{ item: ItemRef; title: string; doi: string | null }> = {
        items: rows,
        nextCursor: null,
      };
      const missing = refs.length - rows.length;
      if (rows.length === 0) {
        return notFound(
          [],
          missing > 0 ? `${missing} 个条目不存在、已删除或不是文献类型` : '没有可返回的条目',
        );
      }
      if (missing > 0) {
        return partial(
          page,
          provenance(),
          `${missing} 个条目不存在、已删除、属于子条目或不是文献类型，已排除`,
        );
      }
      return succeeded(page, provenance(), result.attempts);
    },

    /**
     * 只读：已生成的简记与 remark。
     * 不触发模型调用——生成走插件自己的 AI Key，与 MCP 接入无关。
     */
    async getNote(client, refs, ctx): Promise<ProviderResult<AgentPage<AgentNoteView>>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      if (!Array.isArray(refs) || refs.length === 0) throw invalidRequest('refs 不能为空');
      if (refs.length > limits.maxItemsPerLookup) {
        throw invalidRequest(`refs 最多 ${limits.maxItemsPerLookup} 项`);
      }
      const content = options.content;
      if (!content) {
        return notFound([], '插件尚未提供简记读取通道');
      }
      await auditSafely(client, {
        kind: 'request_accepted',
        summary: '工具调用：get_note',
        details: { tool: 'get_note', requested: refs.length },
      });

      const rows: AgentNoteView[] = [];
      let failed = 0;
      for (const ref of refs) {
        try {
          const found = await content.readNote(ref, ctx);
          if (!found) {
            rows.push({ item: ref, variants: [], remark: null, hasNote: false });
            continue;
          }
          rows.push({
            item: ref,
            variants: found.variants,
            remark: found.remark,
            hasNote: found.variants.length > 0 || Boolean(found.remark),
          });
        } catch {
          failed += 1;
        }
      }
      const page: AgentPage<AgentNoteView> = { items: rows, nextCursor: null };
      if (!rows.length && failed > 0) {
        return notFound([], `${failed} 个条目读取简记失败`);
      }
      if (failed > 0) return partial(page, provenance(), `${failed} 个条目读取简记失败，已跳过`);
      return succeeded(page, provenance());
    },


    async startEnrichment(client, request, ctx): Promise<ProviderResult<AgentEnrichmentAccepted>> {
      try {
        assertAgentAllowed(checkPermission(client, 'read'));
        assertAgentAllowed(checkPermission(client, 'fill_missing'));
        if (request.strategy !== 'fill_missing') {
          throw invalidRequest('首版唯一策略是 fill_missing；不支持覆盖已有字段');
        }
        if (!request.requestId || !/^[A-Za-z0-9._:-]{1,128}$/.test(request.requestId)) {
          throw invalidRequest('requestId 只允许字母、数字与 . _ : -（最长 128 字符）');
        }
        if (request.fields.length === 0) throw invalidRequest('fields 不能为空');
        if (!request.snapshotId && !request.items) {
          throw invalidRequest('snapshotId 与 items 必须提供其一');
        }
        if (request.snapshotId && request.items) {
          throw invalidRequest('snapshotId 与 items 不能同时提供');
        }

        const idempotencyKey = agentIdempotencyKey(
          client.clientId,
          config.instanceId,
          request.requestId,
        );
        const fingerprint = enrichmentRequestFingerprint(request);
        const existing = await existingByKey(idempotencyKey);
        if (existing) {
          if (existing.fingerprint !== fingerprint) {
            throw conflict('相同 requestId 的请求内容不同，请换一个新的 requestId', {
              requestId: request.requestId,
              jobId: existing.jobId,
            });
          }
          return succeeded(acceptedFrom(existing), provenance());
        }

        const scope = request.snapshotId
          ? resolveSnapshotItems(request.snapshotId)
          : await resolveExplicitItems(request.items ?? [], request.fields, ctx);
        const actionable = scope.items.filter((item) => !isTerminalStatus(item.status));
        if (actionable.length === 0) {
          await auditSafely(client, {
            kind: 'request_rejected',
            requestId: request.requestId,
            summary: '补缺请求被拒绝：没有可处理的文献条目',
            details: { tool: 'start_enrichment', skippedCount: scope.skippedCount },
          });
          return notFound(
            [],
            scope.skippedCount > 0
              ? `没有可处理的文献条目（${scope.skippedCount} 项已忽略：非文献、已删除或已有对应字段）`
              : '没有可处理的文献条目',
          );
        }

        const record = buildRecord({
          client,
          requestId: request.requestId,
          idempotencyKey,
          fingerprint,
          kind: request.dryRun ? 'dry_run' : 'enrichment',
          fields: request.fields,
          items: scope.items,
          dryRun: request.dryRun,
          skippedCount: scope.skippedCount,
          sourceJobId: null,
        });

        if (request.dryRun) {
          record.items = record.items.map((item) =>
            isTerminalStatus(item.status)
              ? item
              : {
                  ...item,
                  status: 'success',
                  note: 'dryRun：仅计算范围，未发起请求、未写入',
                },
          );
          record.progress = progressFor(record.items);
          record.status = jobStatusFor(record);
          // dryRun 也留审计痕迹（但不写入、不阻止），便于用户核对"查了范围但没动数据"。
          await auditSafely(client, {
            kind: 'request_accepted',
            requestId: request.requestId,
            jobId: record.jobId,
            summary: '补缺预演（dryRun）：只计算范围，未发起请求、未写入',
            details: {
              tool: 'start_enrichment',
              jobId: record.jobId,
              dryRun: true,
              fields: request.fields,
              itemCount: actionable.length,
              skippedCount: scope.skippedCount,
              snapshotId: request.snapshotId,
            },
          });
        } else {
          await auditOrBlock(client, {
            kind: 'request_accepted',
            requestId: request.requestId,
            jobId: record.jobId,
            summary: '补缺请求已受理（尚未写入任何字段）',
            details: {
              tool: 'start_enrichment',
              jobId: record.jobId,
              fields: request.fields,
              strategy: request.strategy,
              itemCount: actionable.length,
              skippedCount: scope.skippedCount,
              snapshotId: request.snapshotId,
              instanceId: config.instanceId,
              permission: 'fill_missing',
            },
          });
        }

        await startRecord(record, scope.labels);
        return succeeded(acceptedFrom(record), provenance());
      } catch (error) {
        const agentError = toAgentError(error);
        await auditSafely(client, {
          kind: 'request_rejected',
          requestId: request.requestId ?? null,
          summary: `补缺请求被拒绝：${agentError.message}`,
          details: { tool: 'start_enrichment', code: agentError.code },
        });
        throw error;
      }
    },

    async getJob(client, jobId, _ctx): Promise<ProviderResult<AgentJobView>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      const record = await loadOwnJob(client, jobId);
      await auditSafely(client, {
        kind: 'request_accepted',
        jobId: record.jobId,
        summary: '工具调用：get_job',
        details: { tool: 'get_job', status: record.status },
      });
      return succeeded(toAgentJobView(record), provenance());
    },

    async cancelJob(client, jobId, _ctx): Promise<ProviderResult<AgentJobView>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      const record = await loadOwnJob(client, jobId);
      if (isTerminalStatus(record.status)) {
        await auditSafely(client, {
          kind: 'request_accepted',
          jobId: record.jobId,
          summary: '工具调用：cancel_job（任务已结束，未改变状态）',
          details: { tool: 'cancel_job', status: record.status },
        });
        return partial(toAgentJobView(record), provenance(), '任务已结束，取消未改变任何状态');
      }
      if (!executor) throw notReady('未接线补缺任务通道');
      const updated = await executor.cancel(record, '任务已取消（Agent 请求）');
      await auditOrBlock(client, {
        kind: 'job_finished',
        jobId: updated.jobId,
        summary: '任务已由 Agent 取消；已写入的字段不受影响',
        details: {
          tool: 'cancel_job',
          status: updated.status,
          interruption: updated.interruption?.reason ?? null,
          note: '断连不等于取消；取消不代表已写入内容被回滚',
        },
      });
      return succeeded(toAgentJobView(updated), provenance());
    },

    async retryFailed(client, jobId, ctx): Promise<ProviderResult<AgentEnrichmentAccepted>> {
      try {
        assertAgentAllowed(checkPermission(client, 'read'));
        assertAgentAllowed(checkPermission(client, 'fill_missing'));
        const record = await loadOwnJob(client, jobId);
        if (!isTerminalStatus(record.status)) {
          throw conflict('任务尚未结束，暂不能重试失败项', { jobId });
        }
        if (retryableFailedCount(record) === 0) {
          return notFound([], '没有可重试的失败条目（身份不匹配等不可重试错误不计入）');
        }
        const failedItems = record.items.filter(
          (item) => item.status === 'failed' && item.errors.some((error) => error.retryable),
        );
        const idempotencyKey = agentIdempotencyKey(
          client.clientId,
          config.instanceId,
          `retry:${record.jobId}`,
        );
        const fingerprint = JSON.stringify({
          sourceJobId: record.jobId,
          items: failedItems.map((item) => `${item.item.libraryId}/${item.item.itemKey}`).sort(),
          fields: [...record.fields].sort(),
        });
        const existing = await existingByKey(idempotencyKey);
        if (existing) {
          if (existing.fingerprint !== fingerprint) {
            throw conflict('该任务的失败项重试请求已存在且内容不同', { jobId: existing.jobId });
          }
          return succeeded(acceptedFrom(existing), provenance());
        }
        const items: AgentJobItemResult[] = failedItems.map((item) => ({
          item: item.item,
          status: 'not_requested',
          provider: null,
          errors: [],
          note: `重试自任务 ${record.jobId}`,
        }));
        const retryRecord = buildRecord({
          client,
          requestId: `retry:${record.jobId}`,
          idempotencyKey,
          fingerprint,
          kind: 'retry',
          fields: record.fields,
          items,
          dryRun: false,
          skippedCount: 0,
          sourceJobId: record.jobId,
        });
        await auditOrBlock(client, {
          kind: 'request_accepted',
          requestId: retryRecord.requestId,
          jobId: retryRecord.jobId,
          summary: '仅重试失败条目（请求已受理）',
          details: {
            tool: 'retry_failed',
            sourceJobId: record.jobId,
            jobId: retryRecord.jobId,
            itemCount: items.length,
          },
        });
        void ctx;
        await startRecord(retryRecord, new Map());
        return succeeded(acceptedFrom(retryRecord), provenance());
      } catch (error) {
        await auditSafely(client, {
          kind: 'request_rejected',
          jobId,
          summary: `重试请求被拒绝：${toAgentError(error).message}`,
          details: { tool: 'retry_failed' },
        });
        throw error;
      }
    },

    async queryActivity(client, query, ctx): Promise<ProviderResult<AgentPage<AuditEvent>>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      const effective = enforceOwnClient(client, query);
      const filterHash = cursorFilterHash({
        tool: 'query_activity',
        clientId: effective.clientId,
        jobId: effective.jobId,
        operationId: effective.operationId,
        item: effective.item,
        since: effective.since,
        until: effective.until,
        kinds: [...effective.kinds].sort(),
      });
      const cursor = decodeCursor(effective.cursor, filterHash);
      const limit = normalizePageSize(effective.limit);
      const page = await options.activity.queryEvents(
        {
          ...effective,
          cursor: cursor.offset > 0 ? `offset:${cursor.offset}` : null,
          limit: limit + 1,
        },
        ctx,
      );
      await auditSafely(client, {
        kind: 'request_accepted',
        summary: '工具调用：query_activity',
        details: { tool: 'query_activity', limit, offset: cursor.offset },
      });
      const items = page.items.slice(0, limit);
      return succeeded<AgentPage<AuditEvent>>(
        {
          items,
          nextCursor:
            page.items.length > limit ? encodeCursor(cursor.offset + limit, filterHash) : null,
        },
        provenance(),
      );
    },

    async getChanges(client, query, ctx): Promise<ProviderResult<AgentPage<OperationRecord>>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      const effective = enforceOwnClient(client, query);
      const filterHash = cursorFilterHash({
        tool: 'get_changes',
        clientId: effective.clientId,
        jobId: effective.jobId,
        operationId: effective.operationId,
        item: effective.item,
        since: effective.since,
        until: effective.until,
        kinds: [...effective.kinds].sort(),
      });
      const cursor = decodeCursor(effective.cursor, filterHash);
      const limit = normalizePageSize(effective.limit);
      const page = await options.activity.queryOperations(
        {
          ...effective,
          cursor: cursor.offset > 0 ? `offset:${cursor.offset}` : null,
          limit: limit + 1,
        },
        ctx,
      );
      await auditSafely(client, {
        kind: 'request_accepted',
        summary: '工具调用：get_changes',
        details: { tool: 'get_changes', limit, offset: cursor.offset },
      });
      const items = page.items.slice(0, limit);
      return succeeded<AgentPage<OperationRecord>>(
        {
          items,
          nextCursor:
            page.items.length > limit ? encodeCursor(cursor.offset + limit, filterHash) : null,
        },
        provenance(),
      );
    },
  };

  function enforceOwnClient(
    client: AgentClientIdentity,
    query: import('../contracts/agent.js').AgentActivityQuery,
  ): import('../contracts/agent.js').AgentActivityQuery {
    if (query.clientId && query.clientId !== client.clientId) {
      throw unauthorized('只能查询当前客户端自己的操作记录', { clientId: query.clientId });
    }
    return { ...query, clientId: client.clientId };
  }

  return {
    surface,
    auth,
    jobs: options.jobs,
    activity: options.activity,
    config,
    contribution: createAgentUiContribution(config),
    async recoverInterruptedJobs(at) {
      return recoverInterruptedJobs(options.jobs, at ?? now(), logger);
    },
    async whenIdle() {
      if (executor) await executor.whenIdle();
    },
    createContext,
  };
}

/** 只读工具集合（协议层据此判断审计失败是否需要阻止）。 */
export function isReadOnlyTool(name: string): boolean {
  return READ_TOOLS.has(name) || name === 'get_abstract' || name === 'get_text_chunks';
}

export function toolNames(): readonly AgentToolName[] {
  return AGENT_TOOL_NAMES;
}
