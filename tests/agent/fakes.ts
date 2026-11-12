import assert from 'node:assert/strict';
import type {
  AgentActivityQuery,
  AgentClientIdentity,
  AgentEnrichmentField,
  AgentJobItemResult,
  AgentPage,
  AuditEvent,
  OperationRecord,
} from '../../src/contracts/agent.js';
import type { ProviderError } from '../../src/contracts/errors.js';
import type { JobContext } from '../../src/contracts/jobs.js';
import { createNullLogger } from '../../src/contracts/logging.js';
import { createMockJobContext, FIXTURE_TIME } from '../../src/contracts/mocks/index.js';
import { failed, notFound, succeeded } from '../../src/contracts/results.js';
import { createProvenance } from '../../src/contracts/provenance.js';
import { TaskCancelledError } from '../../src/core/index.js';
import { createAgentRuntime } from '../../src/agent/surface.js';
import type { AgentRuntimeSurface } from '../../src/agent/surface.js';
import type {
  AgentActivityStore,
  AgentClientStore,
  AgentCredentialVault,
  AgentEnrichmentAttempt,
  AgentEnrichmentItemOutcome,
  AgentEnrichmentPort,
  AgentJobRecord,
  AgentJobStore,
  AgentLibraryEntry,
  AgentLibraryPort,
  AgentLibraryQuery,
  AgentRuntime,
  AgentSelectionResult,
} from '../../src/agent/types.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';

/**
 * 13-agent 离线测试夹具。
 *
 * 全部为内存实现：不开端口、不联网络、不接触 Zotero 文库。
 * 这里的"审计存储"只是测试替身，证明能力面与注入端口协作正确；
 * 真实实现必须由 12 接 storage 的同一份 history（见 HANDOFF）。
 */

export interface TestClock {
  now(): string;
  advance(ms: number): void;
}

export function createClock(start: string = FIXTURE_TIME): TestClock {
  let current = Date.parse(start);
  return {
    now: () => new Date(current).toISOString(),
    advance(ms) {
      current += ms;
    },
  };
}

export function testProvenance(provider = 'test') {
  return createProvenance({ provider, fetchedAt: FIXTURE_TIME });
}

export interface MemoryJobStore extends AgentJobStore {
  readonly records: Map<string, AgentJobRecord>;
}

export function createMemoryJobStore(seed: AgentJobRecord[] = []): MemoryJobStore {
  const records = new Map<string, AgentJobRecord>();
  for (const record of seed) records.set(record.jobId, record);
  return {
    records,
    async save(record) {
      records.set(record.jobId, record);
    },
    async get(jobId) {
      return records.get(jobId) ?? null;
    },
    async findByKey(idempotencyKey) {
      let newest: AgentJobRecord | null = null;
      for (const record of records.values()) {
        if (record.idempotencyKey !== idempotencyKey) continue;
        if (!newest || record.createdAt >= newest.createdAt) newest = record;
      }
      return newest;
    },
    async list() {
      return [...records.values()];
    },
  };
}

export interface MemoryClientStore extends AgentClientStore {
  readonly records: Map<string, AgentClientIdentity>;
}

export function createMemoryClientStore(): MemoryClientStore {
  const records = new Map<string, AgentClientIdentity>();
  return {
    records,
    async save(identity) {
      records.set(identity.clientId, identity);
    },
    async get(clientId) {
      return records.get(clientId) ?? null;
    },
    async list() {
      return [...records.values()];
    },
  };
}

export interface MemoryCredentialVault extends AgentCredentialVault {
  readonly secrets: Map<string, string>;
}

export function createMemoryCredentialVault(): MemoryCredentialVault {
  const secrets = new Map<string, string>();
  return {
    secrets,
    async put(clientId, secret) {
      secrets.set(clientId, secret);
    },
    async resolve(clientId) {
      return secrets.get(clientId) ?? null;
    },
    async remove(clientId) {
      secrets.delete(clientId);
    },
    async list() {
      return [...secrets.keys()];
    },
  };
}

export interface MemoryActivityStore extends AgentActivityStore {
  readonly events: AuditEvent[];
  readonly operations: OperationRecord[];
  /** 接下来 N 次事件写入失败（模拟审计不可用）。 */
  failEventWrites: number;
  failOperationWrites: number;
  eventAttempts: number;
}

function matchesQuery(
  query: AgentActivityQuery,
  entry: { clientId: string | null; jobId: string | null; at: string },
): boolean {
  if (query.clientId && entry.clientId !== query.clientId) return false;
  if (query.jobId && entry.jobId !== query.jobId) return false;
  if (query.since && entry.at < query.since) return false;
  if (query.until && entry.at > query.until) return false;
  return true;
}

function offsetOf(query: AgentActivityQuery): number {
  if (!query.cursor) return 0;
  const value = Number(String(query.cursor).replace('offset:', ''));
  return Number.isInteger(value) && value > 0 ? value : 0;
}

export function createMemoryActivityStore(): MemoryActivityStore {
  const events: AuditEvent[] = [];
  const operations: OperationRecord[] = [];
  const store: MemoryActivityStore = {
    events,
    operations,
    failEventWrites: 0,
    failOperationWrites: 0,
    eventAttempts: 0,
    async appendEvent(event) {
      store.eventAttempts += 1;
      if (store.failEventWrites > 0) {
        store.failEventWrites -= 1;
        throw new Error('测试：审计存储不可写');
      }
      events.push(event);
    },
    async appendOperation(operation) {
      if (store.failOperationWrites > 0) {
        store.failOperationWrites -= 1;
        throw new Error('测试：变更存储不可写');
      }
      operations.push(operation);
    },
    async queryEvents(query): Promise<AgentPage<AuditEvent>> {
      const filtered = events.filter(
        (event) =>
          matchesQuery(query, { clientId: event.clientId, jobId: event.jobId, at: event.at }) &&
          (query.operationId ? event.operationId === query.operationId : true) &&
          (query.item ? event.itemKey === query.item.itemKey : true) &&
          query.kinds.includes(event.kind),
      );
      const offset = offsetOf(query);
      return { items: filtered.slice(offset, offset + query.limit), nextCursor: null };
    },
    async queryOperations(query): Promise<AgentPage<OperationRecord>> {
      const filtered = operations.filter(
        (operation) =>
          matchesQuery(query, {
            clientId: operation.clientId,
            jobId: operation.jobId,
            at: operation.at,
          }) &&
          (query.operationId ? operation.operationId === query.operationId : true) &&
          (query.item
            ? operation.item.itemKey === query.item.itemKey &&
              operation.item.libraryId === query.item.libraryId
            : true),
      );
      const offset = offsetOf(query);
      return { items: filtered.slice(offset, offset + query.limit), nextCursor: null };
    },
  };
  return store;
}

export interface EntryPatch extends Partial<Omit<AgentLibraryEntry, 'item'>> {
  libraryId?: number;
  itemKey?: string;
}

/** 构造一条文库条目；默认是"缺摘要与全文"的期刊论文。 */
export function libraryEntry(patch: EntryPatch = {}): AgentLibraryEntry {
  const libraryId = patch.libraryId ?? 1;
  const itemKey = patch.itemKey ?? 'AAAA1111';
  return {
    item: { libraryId, itemKey },
    itemType: patch.itemType ?? 'journalArticle',
    title: patch.title === undefined ? `示例论文 ${itemKey}` : patch.title,
    doi: patch.doi === undefined ? `10.1000/${itemKey.toLowerCase()}` : patch.doi,
    deleted: patch.deleted ?? false,
    parentItemKey: patch.parentItemKey ?? null,
    feed: patch.feed ?? false,
    placeholder: patch.placeholder ?? false,
    collections: patch.collections ?? [],
    missing: patch.missing ?? { abstract: true, fulltext: true },
  };
}

export interface FakeLibrary extends AgentLibraryPort {
  readonly searchCalls: AgentLibraryQuery[];
  readonly getCalls: number;
  readonly selectionCalls: number;
  readonly entries: AgentLibraryEntry[];
  selectionVersion: string;
}

export interface FakeLibraryOptions {
  entries?: AgentLibraryEntry[];
  libraryId?: number;
  selectionVersion?: string;
  /** 让 listSelection / search / get 失败，用于验证错误传播。 */
  failure?: 'failed' | 'not_found' | 'partial' | null;
}

export function createFakeLibrary(options: FakeLibraryOptions = {}): FakeLibrary {
  const entries = options.entries ?? [];
  const libraryId = options.libraryId ?? 1;
  const library: FakeLibrary = {
    entries,
    searchCalls: [],
    get selectionCalls() {
      return selectionCount;
    },
    get getCalls() {
      return getCount;
    },
    selectionVersion: options.selectionVersion ?? 'selection-v1',
    async listSelection() {
      selectionCount += 1;
      if (options.failure === 'failed') {
        return failed({
          code: 'unknown',
          message: '无法读取选择',
          retryable: false,
          skipProviderForJob: false,
          httpStatus: null,
          provider: 'zotero',
        });
      }
      const selection: AgentSelectionResult = {
        libraryId,
        entries,
        selectionVersion: library.selectionVersion,
      };
      return succeeded(selection, testProvenance('zotero'));
    },
    async search(query) {
      library.searchCalls.push(query);
      if (options.failure === 'failed') {
        return failed({
          code: 'unknown',
          message: '检索失败',
          retryable: true,
          skipProviderForJob: false,
          httpStatus: null,
          provider: 'zotero',
        });
      }
      const text = query.text?.toLowerCase() ?? null;
      const filtered = entries.filter((entry) => {
        if (text) {
          const haystack = `${entry.title ?? ''} ${entry.doi ?? ''}`.toLowerCase();
          if (!haystack.includes(text)) return false;
        }
        if (query.collection) {
          if (
            !entry.collections.some(
              (collection) =>
                collection.libraryId === query.collection?.libraryId &&
                collection.collectionKey === query.collection?.collectionKey,
            )
          ) {
            return false;
          }
        }
        if (query.missingField === 'abstract' && !entry.missing.abstract) return false;
        if (query.missingField === 'fulltext' && !entry.missing.fulltext) return false;
        if (query.missingField === 'doi' && entry.doi !== null) return false;
        return true;
      });
      return succeeded(
        filtered.slice(query.offset, query.offset + query.limit),
        testProvenance('zotero'),
      );
    },
    async get(refs) {
      getCount += 1;
      const wanted = new Set(refs.map((ref) => `${ref.libraryId}/${ref.itemKey}`));
      return succeeded(
        entries.filter((entry) => wanted.has(`${entry.item.libraryId}/${entry.item.itemKey}`)),
        testProvenance('zotero'),
      );
    },
  };
  let selectionCount = 0;
  let getCount = 0;
  return library;
}

export type EnrichmentBehavior =
  | 'success'
  | 'no_write'
  | 'not_found'
  | 'fail_retryable'
  | 'fail_permanent'
  | 'hang';

export interface FakeEnrichment extends AgentEnrichmentPort {
  readonly calls: { item: { libraryId: number; itemKey: string }; fields: AgentEnrichmentField[] }[];
  behavior: (itemKey: string) => EnrichmentBehavior;
  supportedFieldsList: AgentEnrichmentField[];
}

export function createFakeEnrichment(options: {
  behavior?: (itemKey: string) => EnrichmentBehavior;
  fields?: AgentEnrichmentField[];
} = {}): FakeEnrichment {
  const calls: FakeEnrichment['calls'] = [];
  let counter = 0;
  const port: FakeEnrichment = {
    calls,
    behavior: options.behavior ?? (() => 'success'),
    supportedFieldsList: options.fields ?? ['abstract', 'fulltext'],
    supportedFields() {
      return [...port.supportedFieldsList];
    },
    async enrichItem(request, ctx: JobContext): Promise<AgentEnrichmentItemOutcome> {
      calls.push({ item: request.item, fields: [...request.fields] });
      const mode = port.behavior(request.item.itemKey);
      if (mode === 'hang') {
        await new Promise<void>((_resolve, reject) => {
          if (ctx.signal.aborted) {
            reject(new TaskCancelledError());
            return;
          }
          ctx.signal.addEventListener('abort', () => reject(new TaskCancelledError()), { once: true });
        });
      }
      const attempts: AgentEnrichmentAttempt[] = [
        { provider: 'crossref', status: mode === 'not_found' ? 'not_found' : 'success', error: null, note: null },
      ];
      if (mode === 'fail_retryable' || mode === 'fail_permanent') {
        const error: ProviderError = {
          code: mode === 'fail_retryable' ? 'server_error' : 'identity_mismatch',
          message: mode === 'fail_retryable' ? '来源 503' : 'DOI 不一致，需人工复核',
          retryable: mode === 'fail_retryable',
          skipProviderForJob: false,
          httpStatus: mode === 'fail_retryable' ? 503 : null,
          provider: 'crossref',
        };
        return {
          status: 'failed',
          provider: 'crossref',
          errors: [error],
          note: error.message,
          attempts: [{ provider: 'crossref', status: 'failed', error, note: null }],
          operations: [],
        };
      }
      if (mode === 'not_found') {
        return {
          status: 'not_found',
          provider: null,
          errors: [],
          note: '未找到可用的摘要',
          attempts,
          operations: [],
        };
      }
      if (mode === 'no_write') {
        return {
          status: 'success',
          provider: 'crossref',
          errors: [],
          note: '已有摘要，保留原值',
          attempts,
          operations: [],
        };
      }
      counter += 1;
      return {
        status: 'success',
        provider: 'crossref',
        errors: [],
        note: null,
        attempts,
        operations: [
          {
            field: 'abstract',
            previousValue: null,
            newValue: `测试摘要正文 ${counter}`,
            undoToken: `undo-${counter}`,
          },
        ],
      };
    },
  };
  return port;
}

export interface HarnessOptions {
  library?: AgentLibraryPort;
  enrichment?: AgentEnrichmentPort;
  /** 只读：简记与关键词（v1.3.0）。 */
  content?: import('../../src/contracts/agent.js').AgentContentReader;
  /** 只读：完整条目、收藏夹、引文网络与推荐（v1.6.0）。 */
  catalog?: import('../../src/contracts/agent.js').AgentCatalogPort;
  /** 写入：加入收藏夹（v1.6.0）。 */
  collectionWriter?: import('../../src/contracts/agent.js').AgentCollectionWritePort;
  activity?: AgentActivityStore;
  jobs?: AgentJobStore;
  clients?: AgentClientStore;
  credentials?: AgentCredentialVault;
  auditOnFailure?: 'block' | 'report_and_continue';
  limits?: Partial<import('../../src/agent/types.js').AgentLimits>;
  readiness?: () => { ready: boolean; reason: string | null };
  instanceId?: string;
  pluginVersion?: string;
  contractsVersion?: string;
  clock?: TestClock;
}

export interface Harness {
  runtime: AgentRuntime;
  surface: AgentRuntimeSurface;
  clock: TestClock;
  jobs: AgentJobStore;
  activity: AgentActivityStore;
  clients: AgentClientStore;
  credentials: AgentCredentialVault;
  ctx: ReturnType<typeof createMockJobContext>;
  pair(displayName?: string): Promise<{ client: AgentClientIdentity; token: string }>;
}

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const clock = options.clock ?? createClock();
  const jobs = options.jobs ?? createMemoryJobStore();
  const activity = options.activity ?? createMemoryActivityStore();
  const clients = options.clients ?? createMemoryClientStore();
  const credentials = options.credentials ?? createMemoryCredentialVault();
  const runtime = createAgentRuntime({
    instanceId: options.instanceId ?? 'instance-test-1',
    pluginVersion: options.pluginVersion ?? '0.2.0-dev',
    contractsVersion: options.contractsVersion ?? CONTRACTS_VERSION,
    library: options.library,
    enrichment: options.enrichment,
    content: options.content,
    catalog: options.catalog,
    collectionWriter: options.collectionWriter,
    jobs,
    activity,
    clients,
    credentials,
    logger: createNullLogger(),
    now: () => clock.now(),
    auditOnFailure: options.auditOnFailure,
    limits: options.limits,
    readiness: options.readiness,
  });
  const ctx = createMockJobContext({ now: () => clock.now() });

  const harness: Harness = {
    runtime,
    surface: runtime.surface,
    clock,
    jobs,
    activity,
    clients,
    credentials,
    ctx,
    async pair(displayName = 'Codex 测试客户端') {
      const code = runtime.auth.createPairingCode();
      const result = await runtime.auth.pair({ code: code.code, displayName });
      assert.equal(result.ok, true, result.error?.message);
      assert.ok(result.client && result.token);
      return { client: result.client, token: result.token };
    },
  };
  return harness;
}

/** 便捷断言：结果必须是 success，并返回其 value。 */
export function mustSucceed<T>(result: { status: string; value: T | null; error: unknown }): T {
  assert.equal(result.status, 'success', JSON.stringify(result.error));
  assert.ok(result.value !== null);
  return result.value;
}

export function jobItem(record: AgentJobRecord, itemKey: string): AgentJobItemResult {
  const found = record.items.find((item) => item.item.itemKey === itemKey);
  assert.ok(found, `任务中缺少条目 ${itemKey}`);
  return found;
}

/** 构造一条任务记录；默认是"运行中、尚未处理任何条目"。 */
export function jobRecord(patch: Partial<AgentJobRecord> = {}): AgentJobRecord {
  const itemRef = patch.items?.[0]?.item ?? { libraryId: 1, itemKey: 'BIB00001' };
  const items: AgentJobItemResult[] =
    patch.items ?? [
      { item: itemRef, status: 'not_requested', provider: null, errors: [], note: null },
    ];
  return {
    jobId: patch.jobId ?? 'job-seeded-1',
    clientId: patch.clientId ?? 'client-seeded',
    instanceId: patch.instanceId ?? 'instance-test-1',
    requestId: patch.requestId ?? 'req-seeded',
    idempotencyKey: patch.idempotencyKey ?? 'agent:client-seeded:instance-test-1:req-seeded',
    fingerprint: patch.fingerprint ?? '{}',
    kind: patch.kind ?? 'enrichment',
    fields: patch.fields ?? ['abstract'],
    items,
    status: patch.status ?? 'running',
    progress: patch.progress ?? {
      total: items.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      currentLabel: null,
    },
    createdAt: patch.createdAt ?? FIXTURE_TIME,
    startedAt: patch.startedAt ?? FIXTURE_TIME,
    finishedAt: patch.finishedAt ?? null,
    dryRun: patch.dryRun ?? false,
    skippedCount: patch.skippedCount ?? 0,
    interruption: patch.interruption ?? null,
    sourceJobId: patch.sourceJobId ?? null,
    auditDegraded: patch.auditDegraded ?? false,
  };
}

/** 轮询等待条件成立（仅测试使用，最多等待 timeoutMs）。 */
export async function waitFor(
  predicate: () => boolean,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 2000;
  const intervalMs = options.intervalMs ?? 5;
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('测试等待超时');
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export { createNullLogger, failed, notFound, succeeded, TaskCancelledError };
