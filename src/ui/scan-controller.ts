import { CONTRACTS_VERSION } from '../contracts/version.js';
import type { CitationDirection, CitationBudget } from '../contracts/citations.js';
import type { JobContext, JobProgress } from '../contracts/jobs.js';
import type { ItemRef } from '../contracts/identity.js';
import type { JobLogger } from '../contracts/logging.js';
import { createNullLogger } from '../contracts/logging.js';
import type { JournalMetric } from '../contracts/metrics.js';
import { createProvenance } from '../contracts/provenance.js';
import type { ServiceMap } from '../contracts/services.js';
import type { AbstractWriteRequest, StoredCitationGraph, WriteOutcome } from '../contracts/storage.js';
import { scanItems, scanLocalItems } from './scan.js';
import {
  canFill,
  canRetry,
  canRun,
  canScan,
  createScanState,
  reduceScan,
  type RunItemOutcome,
  type RunSummary,
  type ScanAction,
  type ScanWindowState,
} from './scan-state.js';
import {
  createFieldSelection,
  createScopeSelection,
  itemKeyOf,
  type FieldSelection,
  type ScanField,
  type ScannedItem,
  type ScopeSelection,
} from './types.js';
import { planWrites, type PlannedWrite } from './write-plan.js';
import { sanitizeForUser } from './messages.js';

/**
 * 补全窗口控制器：扫描 → 预览 → 执行 → 取消 → 重试。
 *
 * 约束：
 * - 只通过 ServiceMap 调用服务，不直接联网、不直接写库；
 * - 取消后不再发起任何写入；
 * - 重试只处理失败或未执行的条目。
 */
export interface ScanControllerOptions {
  services: ServiceMap;
  label?: (item: ItemRef) => string;
  now?: () => string;
  logger?: JobLogger;
  initialScope?: ScopeSelection;
  initialFields?: FieldSelection;
  /** 打开窗口时收集的本地事实（`libraryId/itemKey` → 是否有全文）。 */
  localFacts?: Record<string, { hasFulltext: boolean }>;
  /** 本地期刊信息目录：命中缓存就不再查指标接口。 */
  journalCache?: { freshMetrics(journalKey: string): Promise<JournalMetric[] | null> };
  /** 测试注入；缺省用内部实现。 */
  createContext?: (
    jobId: string,
    signal: AbortSignal,
    onProgress: (update: Partial<JobProgress>) => void,
  ) => JobContext;
}

export interface ScanController {
  readonly state: ScanWindowState;
  readonly currentJobId: string | null;
  subscribe(listener: (state: ScanWindowState) => void): () => void;
  setScope(scope: ScopeSelection): void;
  toggleField(field: ScanField, enabled: boolean): void;
  /** 恢复默认字段选择（界面顶部的“恢复默认”）。 */
  resetOptions(): void;
  confirmReview(key: string): void;
  /** 只读载入本地已有状态（不联网、不写入），打开窗口时调用。 */
  refreshLocal(): Promise<ScanWindowState>;
  /** 一键补充缺失：查询缺口 → 自动写入 → 重新载入本地状态。 */
  fillGaps(): Promise<ScanWindowState>;
  scan(): Promise<ScanWindowState>;
  run(): Promise<ScanWindowState>;
  cancel(): void;
  retry(): Promise<ScanWindowState>;
  /** 手动粘贴摘要并写入 abstractNote（用户从 DOI 页面复制的内容）。 */
  manualAbstract(input: ManualAbstractInput): Promise<ManualAbstractOutcome>;
  dispose(): void;
}

export interface ManualAbstractInput {
  item: ItemRef;
  text: string;
  /** 用户复制摘要的来源页面（一般是 doi.org 链接）；没有 DOI 时为 null。 */
  sourceUrl: string | null;
}

export interface ManualAbstractOutcome {
  ok: boolean;
  message: string;
}

/** 手动摘要的长度范围：短于此多半是没复制全，长于此基本是整页 HTML。 */
export const MANUAL_ABSTRACT_MIN = 40;
export const MANUAL_ABSTRACT_MAX = 20000;

/**
 * 手动摘要的校验（纯函数，便于测试）。
 * 返回 null 表示通过，否则是给用户看的原因。
 */
export function validateManualAbstract(text: string, hasExisting: boolean): string | null {
  if (hasExisting) return '条目已有摘要，已保留；如需修改请直接在 Zotero 里编辑';
  const value = text.replace(/\r\n?/g, '\n').trim();
  if (value.length < MANUAL_ABSTRACT_MIN || value.length > MANUAL_ABSTRACT_MAX) {
    return `请只粘贴摘要正文（${MANUAL_ABSTRACT_MIN}–${MANUAL_ABSTRACT_MAX} 字符，当前 ${value.length}）`;
  }
  if (/<(?:html|body|script)\b/i.test(value)) return '请粘贴摘要正文，不要粘贴网页代码';
  return null;
}

const CITATION_BUDGET: CitationBudget = { depth: 1, maxEdges: 100 };

function tallyWrites(writes: { status: string }[]): { written: number; skipped: number; failed: number } {
  let written = 0;
  let skipped = 0;
  let failed = 0;
  for (const write of writes) {
    if (write.status === 'written') written += 1;
    else if (write.status === 'skipped' || write.status === 'conflict') skipped += 1;
    else if (write.status === 'failed' || write.status === 'denied') failed += 1;
  }
  return { written, skipped, failed };
}

function summarize(outcomes: RunItemOutcome[], pending: number, cancelledCount: number): RunSummary {
  const totals = tallyWrites(outcomes.flatMap((outcome) => outcome.writes));
  return {
    total: outcomes.length,
    written: totals.written,
    skipped: totals.skipped,
    failed: totals.failed,
    cancelledCount,
    pending,
    items: outcomes,
  };
}

export function createScanController(options: ScanControllerOptions): ScanController {
  let state = createScanState({
    scope: createScopeSelection(options.initialScope),
    fields: createFieldSelection(options.initialFields),
  });
  const listeners = new Set<(state: ScanWindowState) => void>();
  const logger = options.logger ?? createNullLogger();
  const now = options.now ?? (() => new Date().toISOString());
  let controller: AbortController | null = null;
  let currentJobId: string | null = null;
  let jobCounter = 0;
  let disposed = false;

  const notify = (): void => {
    for (const listener of [...listeners]) listener(state);
  };

  const dispatch = (action: ScanAction): void => {
    const next = reduceScan(state, action);
    if (next === state) return;
    state = next;
    notify();
  };

  const makeContext = (jobId: string, signal: AbortSignal): JobContext => {
    const onProgress = (update: Partial<JobProgress>): void => {
      if (state.phase === 'scanning') dispatch({ type: 'scan_progress', progress: update });
      else if (state.phase === 'running' || state.phase === 'cancelling') {
        dispatch({ type: 'run_progress', progress: update });
      }
    };
    if (options.createContext) return options.createContext(jobId, signal, onProgress);
    return { jobId, signal, logger, now, reportProgress: onProgress };
  };

  async function executeAbstract(scanned: ScannedItem, ctx: JobContext): Promise<WriteOutcome | 'cancelled'> {
    const candidate = scanned.abstract.value;
    if (!candidate) {
      return {
        status: 'skipped',
        writtenFields: [],
        reason: '候选摘要已失效',
        conflictPreview: null,
        undoToken: null,
      };
    }
    const request: AbstractWriteRequest = {
      item: scanned.item,
      expectedCurrentValue: scanned.existingAbstract,
      text: candidate.text,
      provenance: candidate.provenance,
      userConfirmed: true,
    };
    if (ctx.signal.aborted) return 'cancelled';
    const result = await options.services.storage.writeAbstract(request, ctx);
    if (!result.value) {
      return {
        status: 'failed',
        writtenFields: [],
        reason: result.error?.message ?? '摘要写入没有返回结果',
        conflictPreview: null,
        undoToken: null,
      };
    }
    return result.value;
  }

  async function executeCitations(
    scanned: ScannedItem,
    ctx: JobContext,
  ): Promise<{ outcome: WriteOutcome | 'cancelled'; used: number }> {
    const identity = scanned.identity.value;
    if (!identity) {
      return {
        outcome: {
          status: 'skipped',
          writtenFields: [],
          reason: '缺少可用的文献身份，未抓取引文',
          conflictPreview: null,
          undoToken: null,
        },
        used: 0,
      };
    }
    const counts = scanned.citations.value?.statistics?.perSource ?? [];
    const directions: CitationDirection[] = ['references', 'citations'];
    let last: WriteOutcome | 'cancelled' = 'cancelled';
    let used = 0;
    for (const direction of directions) {
      if (ctx.signal.aborted) return { outcome: 'cancelled', used };
      const page = await options.services.citations.fetchEdges(identity, direction, CITATION_BUDGET, ctx);
      used += 1;
      if (!page.value) {
        last = {
          status: 'failed',
          writtenFields: [],
          reason: page.error?.message ?? page.note ?? '未取到引文数据',
          conflictPreview: null,
          undoToken: null,
        };
        continue;
      }
      const graph: StoredCitationGraph = {
        identity,
        direction,
        edges: page.value.edges,
        counts,
        coverage: page.value.coverage,
        schemaVersion: CONTRACTS_VERSION,
      };
      if (ctx.signal.aborted) return { outcome: 'cancelled', used };
      const written = await options.services.storage.writeCitationGraph(graph, ctx);
      used += 1;
      last = written.value ?? {
        status: 'failed',
        writtenFields: [],
        reason: written.error?.message ?? '引文图写入没有返回结果',
        conflictPreview: null,
        undoToken: null,
      };
    }
    return { outcome: last, used };
  }

  async function executeMetrics(scanned: ScannedItem, ctx: JobContext): Promise<WriteOutcome | 'cancelled'> {
    const metrics = scanned.metrics.value;
    if (!metrics || !metrics.length) {
      return { status: 'skipped', writtenFields: [], reason: '没有可写入的指标', conflictPreview: null, undoToken: null };
    }
    const journal = scanned.identity.value?.journal;
    const journalKey = journal?.issn ?? journal?.issnL ?? journal?.title ?? itemKeyOf(scanned.item);
    if (ctx.signal.aborted) return 'cancelled';
    const result = await options.services.storage.writeMetrics(
      { journalKey, metrics, schemaVersion: CONTRACTS_VERSION },
      ctx,
    );
    if (!result.value) {
      return {
        status: 'failed',
        writtenFields: [],
        reason: result.error?.message ?? '指标写入没有返回结果',
        conflictPreview: null,
        undoToken: null,
      };
    }
    return result.value;
  }

  async function executeItem(
    scanned: ScannedItem,
    writes: PlannedWrite[],
    ctx: JobContext,
  ): Promise<{ outcome: RunItemOutcome; pending: number; cancelled: boolean }> {
    const results: RunItemOutcome['writes'] = [];
    const messages: string[] = [];
    let pending = 0;
    let cancelled = false;

    for (const [index, write] of writes.entries()) {
      if (ctx.signal.aborted) {
        cancelled = true;
        pending = writes.length - index;
        for (const rest of writes.slice(index)) results.push({ kind: rest.kind, status: 'pending', reason: '未执行' });
        break;
      }
      try {
        let outcome: WriteOutcome | 'cancelled';
        if (write.kind === 'abstract') outcome = await executeAbstract(scanned, ctx);
        else if (write.kind === 'citations') outcome = (await executeCitations(scanned, ctx)).outcome;
        else outcome = await executeMetrics(scanned, ctx);
        if (outcome === 'cancelled') {
          cancelled = true;
          pending = writes.length - index;
          results.push({ kind: write.kind, status: 'pending', reason: '已取消' });
          break;
        }
        results.push({ kind: write.kind, status: outcome.status, reason: outcome.reason });
        if (outcome.reason) messages.push(outcome.reason);
      } catch (error) {
        results.push({ kind: write.kind, status: 'failed', reason: sanitizeForUser(String(error)) });
        messages.push(sanitizeForUser(String(error)));
      }
      if (ctx.signal.aborted) {
        cancelled = true;
        pending = writes.length - index - 1;
        for (const rest of writes.slice(index + 1)) results.push({ kind: rest.kind, status: 'pending', reason: '未执行' });
        break;
      }
    }

    const totals = tallyWrites(results);
    const status = cancelled
      ? 'cancelled'
      : totals.failed > 0
        ? 'failed'
        : totals.written > 0
          ? 'success'
          : 'partial';
    return {
      outcome: { item: scanned.item, label: scanned.label, status, writes: results, messages },
      pending,
      cancelled,
    };
  }

  function rowsForRun(): ScannedItem[] {
    if (!state.retryKeys.length) return state.rows;
    const keys = new Set(state.retryKeys);
    return state.rows.filter((row) => keys.has(itemKeyOf(row.item)));
  }

  async function run(): Promise<ScanWindowState> {
    if (disposed || !canRun(state)) return state;
    const rows = rowsForRun();
    const confirmed = new Set(state.confirmedKeys);
    const planned = rows
      .map((row) => ({ row, plan: planWrites([row], { fields: state.fields, confirmedKeys: confirmed }) }))
      .filter((entry) => entry.plan.writes.length > 0);
    const totalWrites = planned.reduce((sum, entry) => sum + entry.plan.writes.length, 0);

    jobCounter += 1;
    currentJobId = `pe-ui-run-${jobCounter}`;
    controller = new AbortController();
    const ctx = makeContext(currentJobId, controller.signal);
    dispatch({ type: 'run_started', total: totalWrites });

    const outcomes: RunItemOutcome[] = [];
    let pending = 0;
    let cancelledCount = 0;
    let succeeded = 0;
    let stopped = false;

    for (const [index, entry] of planned.entries()) {
      if (ctx.signal.aborted) {
        stopped = true;
        cancelledCount += planned.length - index;
        pending += planned.slice(index).reduce((sum, item) => sum + item.plan.writes.length, 0);
        break;
      }
      const result = await executeItem(entry.row, entry.plan.writes, ctx);
      outcomes.push(result.outcome);
      if (result.cancelled) {
        stopped = true;
        pending += result.pending;
        cancelledCount += planned.length - index - 1;
        for (const rest of planned.slice(index + 1)) {
          pending += rest.plan.writes.length;
        }
        break;
      }
      if (result.outcome.status === 'success') succeeded += 1;
      const totals = tallyWrites(result.outcome.writes);
      const failedSoFar = outcomes.reduce((sum, outcome) => sum + tallyWrites(outcome.writes).failed, 0);
      ctx.reportProgress({
        total: planned.length,
        completed: index + 1,
        succeeded,
        failed: failedSoFar,
        skipped: totals.skipped,
        currentLabel: entry.row.label,
      });
    }

    const summary = summarize(outcomes, pending, cancelledCount);
    if (stopped) dispatch({ type: 'run_cancelled', summary });
    else dispatch({ type: 'run_completed', summary });
    currentJobId = null;
    controller = null;
    return state;
  }

  return {
    get state() {
      return state;
    },
    get currentJobId() {
      return currentJobId;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setScope(scope) {
      dispatch({ type: 'scope_changed', scope });
    },
    toggleField(field, enabled) {
      dispatch({ type: 'field_toggled', field, enabled });
    },
    resetOptions() {
      dispatch({ type: 'options_reset', fields: createFieldSelection() });
    },
    confirmReview(key) {
      dispatch({ type: 'review_confirmed', key });
    },
    async scan() {
      if (disposed || !canScan(state)) return state;
      jobCounter += 1;
      currentJobId = `pe-ui-scan-${jobCounter}`;
      controller = new AbortController();
      const ctx = makeContext(currentJobId, controller.signal);
      dispatch({ type: 'scan_started', label: '正在扫描缺口，只读取，不写入。' });
      try {
        const outcome = await scanItems(state.scope.items, state.fields, ctx, {
          services: options.services,
          resolveLabel: options.label,
          localFacts: options.localFacts,
          journalCache: options.journalCache,
        });
        if (outcome.cancelled || ctx.signal.aborted) dispatch({ type: 'scan_cancelled' });
        else dispatch({ type: 'scan_succeeded', rows: outcome.items, skipped: outcome.skipped });
      } catch (error) {
        dispatch({ type: 'scan_failed', message: String(error) });
      } finally {
        currentJobId = null;
        controller = null;
      }
      return state;
    },
    async refreshLocal() {
      if (disposed) return state;
      if (state.phase === 'scanning' || state.phase === 'running' || state.phase === 'cancelling') return state;
      jobCounter += 1;
      currentJobId = `pe-ui-local-${jobCounter}`;
      controller = new AbortController();
      const ctx = makeContext(currentJobId, controller.signal);
      try {
        const outcome = await scanLocalItems(state.scope.items, ctx, {
          services: options.services,
          resolveLabel: options.label,
          localFacts: options.localFacts,
        });
        if (!ctx.signal.aborted) {
          // 列表的条目集合保持不变：按打开窗口时的顺序对齐；读不到数据的条目沿用上一次的结果。
          const previous = new Map(state.rows.map((row) => [itemKeyOf(row.item), row]));
          const fresh = new Map(outcome.items.map((row) => [itemKeyOf(row.item), row]));
          const pick = (item: ItemRef): ScannedItem | undefined => {
            const key = itemKeyOf(item);
            const before = previous.get(key);
            const now = fresh.get(key);
            if (!now) return before;
            // identity 为 not_requested 说明这次没读到，用上次的数据而不是清空。
            return before && now.identity.status === 'not_requested' ? before : now;
          };
          const ordered = state.scope.items
            .map((item) => pick(item))
            .filter((row): row is ScannedItem => Boolean(row));
          dispatch({
            type: 'local_loaded',
            rows: ordered.length ? ordered : outcome.items,
            skipped: outcome.skipped,
            label: `已载入本地状态：${ordered.length} 篇；正文与全文为库里现有内容。`,
          });
        }
      } catch (error) {
        dispatch({ type: 'local_failed', message: `载入本地状态失败：${String(error)}` });
      } finally {
        currentJobId = null;
        controller = null;
      }
      return state;
    },
    async fillGaps() {
      if (disposed || !canFill(state)) return state;
      await this.scan();
      if (state.phase === 'preview' && canRun(state)) await run();
      await this.refreshLocal();
      return state;
    },
    async run() {
      return run();
    },
    cancel() {
      if (state.phase !== 'scanning' && state.phase !== 'running') return;
      dispatch({ type: 'cancelling' });
      controller?.abort();
    },
    async retry() {
      if (disposed || !canRetry(state) || !state.summary) return state;
      const attempted = new Set(state.summary.items.map((item) => itemKeyOf(item.item)));
      const keys = [
        ...state.summary.items
          .filter((item) => item.status !== 'success')
          .map((item) => itemKeyOf(item.item)),
        ...state.rows.filter((row) => !attempted.has(itemKeyOf(row.item))).map((row) => itemKeyOf(row.item)),
      ];
      const unique = [...new Set(keys)];
      if (!unique.length) return state;
      dispatch({ type: 'retry_prepared', keys: unique });
      return run();
    },
    async manualAbstract(input) {
      if (disposed) return { ok: false, message: '窗口已关闭，摘要未写入。' };
      const key = itemKeyOf(input.item);
      const row = state.rows.find((entry) => itemKeyOf(entry.item) === key) ?? null;
      const invalid = validateManualAbstract(input.text, Boolean(row?.existingAbstract?.trim()));
      if (invalid) return { ok: false, message: invalid };
      const text = input.text.replace(/\r\n?/g, '\n').trim();
      jobCounter += 1;
      const ctx = makeContext(`pe-ui-manual-${jobCounter}`, new AbortController().signal);
      const request: AbstractWriteRequest = {
        item: input.item,
        expectedCurrentValue: row?.existingAbstract ?? null,
        text,
        provenance: createProvenance({
          provider: 'manual-paste',
          sourceUrl: input.sourceUrl,
          fetchedAt: now(),
          schemaVersion: CONTRACTS_VERSION,
          method: 'manual-paste',
          note: '用户从来源页面复制摘要后粘贴，写入即视为人工确认',
        }),
        userConfirmed: true,
      };
      try {
        const result = await options.services.storage.writeAbstract(request, ctx);
        if (!result.value) {
          const reason = result.error?.message ?? result.note ?? '没有返回结果';
          return { ok: false, message: `摘要未写入：${sanitizeForUser(reason)}` };
        }
        if (result.value.status !== 'written') {
          const reason = result.value.reason ?? result.value.status;
          return { ok: false, message: `摘要未写入：${sanitizeForUser(reason)}` };
        }
        // 行内立即更新，不必重新联网扫描。
        const rows = state.rows.map((entry) =>
          itemKeyOf(entry.item) === key ? { ...entry, existingAbstract: text } : entry,
        );
        dispatch({ type: 'local_loaded', rows, skipped: [], label: `已保存手动摘要：${text.length} 字。` });
        return { ok: true, message: `已保存手动摘要：${text.length} 字。` };
      } catch (error) {
        return { ok: false, message: `摘要写入失败：${sanitizeForUser(String(error))}` };
      }
    },
    dispose() {
      disposed = true;
      controller?.abort();
      listeners.clear();
    },
  };
}
