import type { AgentJobItemResult, AgentJobView } from '../contracts/agent.js';
import { interruptedByRestart } from '../contracts/jobs.js';
import type { JobProgress } from '../contracts/jobs.js';
import type { ProviderError } from '../contracts/errors.js';
import { isTerminalStatus, type OutcomeStatus } from '../contracts/status.js';
import {
  DuplicateTaskError,
  TaskCancelledError,
  failureFrom,
  isAborted,
  type JobQueue,
} from '../core/index.js';
import type { JobLogger } from '../contracts/logging.js';
import type { ItemRef } from '../contracts/identity.js';
import { hashText, itemKeyOf } from './ids.js';
import type {
  AgentAuditRecorder,
  AgentEnrichmentItemOutcome,
  AgentEnrichmentPort,
  AgentJobExecutor,
  AgentJobRecord,
  AgentJobStore,
} from './types.js';

/**
 * 补缺任务编排。
 *
 * 复用 core 的队列（幂等键、取消、限速、重试）与任务上下文；本模块只负责：
 * - 把批次展开成逐条目的队列任务；
 * - 汇总逐项结果与进度；
 * - 在任务完成/取消/审计失败时如实记录状态（请求已受理 ≠ 写入成功）。
 *
 * 断连不等于取消：只有显式 cancel_job 才会中止；超时不等于写入失败，
 * 条目结果保留 `partial`/`failed` 与来源尝试，供调用方先查任务再决定是否重试。
 */

export interface AgentJobExecutorOptions {
  enrichment: AgentEnrichmentPort;
  jobs: AgentJobStore;
  activity: AgentAuditRecorder;
  logger: JobLogger;
  queue: JobQueue;
  instanceId: string;
  now?: () => string;
  hash?: (text: string) => Promise<string>;
}

export function progressFor(items: readonly AgentJobItemResult[], currentLabel: string | null = null): JobProgress {
  let completed = 0;
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  for (const item of items) {
    if (!isTerminalStatus(item.status)) continue;
    completed += 1;
    if (item.status === 'success' || item.status === 'partial') succeeded += 1;
    else if (item.status === 'failed') failed += 1;
    else skipped += 1;
  }
  return { total: items.length, completed, succeeded, failed, skipped, currentLabel };
}

/** 可重试的失败条目数：身份不匹配等不可重试错误不计入。 */
export function retryableFailedCount(record: AgentJobRecord): number {
  return record.items.filter(
    (item) => item.status === 'failed' && item.errors.some((error) => error.retryable),
  ).length;
}

export function jobStatusFor(record: AgentJobRecord): OutcomeStatus {
  if (record.interruption) return 'cancelled';
  if (record.items.some((item) => !isTerminalStatus(item.status))) return 'running';
  const failed = record.items.filter((item) => item.status === 'failed').length;
  const succeeded = record.items.filter(
    (item) => item.status === 'success' || item.status === 'partial',
  ).length;
  const cancelledCount = record.items.filter((item) => item.status === 'cancelled').length;
  if (failed > 0 && succeeded > 0) return 'partial';
  if (failed > 0) return 'failed';
  if (succeeded > 0) return 'success';
  if (cancelledCount > 0) return 'cancelled';
  return 'not_found';
}

export function toAgentJobView(record: AgentJobRecord): AgentJobView {
  return {
    jobId: record.jobId,
    status: record.status,
    progress: record.progress,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    items: record.items,
    retryableFailedCount: retryableFailedCount(record),
    interruption: record.interruption,
  };
}

/**
 * 进程重启后的处理：把上次未结束的任务标记为 `cancelled` + `interruption.reason='process_restart'`。
 *
 * 明确不做的事：不标 `failed`（会被误当确定失败而盲目重试），
 * 不自动续跑，也不猜测未完成条目是否已写入。
 */
export async function recoverInterruptedJobs(
  store: AgentJobStore,
  at: string,
  logger: JobLogger,
): Promise<AgentJobRecord[]> {
  const records = await store.list();
  const recovered: AgentJobRecord[] = [];
  for (const record of records) {
    if (record.status !== 'running' && record.status !== 'not_requested') continue;
    const items = record.items.map((item) =>
      isTerminalStatus(item.status)
        ? item
        : {
            ...item,
            status: 'cancelled' as OutcomeStatus,
            note: item.note ?? '进程重启导致中断，未自动续跑',
          },
    );
    const updated: AgentJobRecord = {
      ...record,
      items,
      status: 'cancelled',
      finishedAt: at,
      progress: progressFor(items),
      interruption: interruptedByRestart(record.progress.completed, at),
    };
    await store.save(updated);
    recovered.push(updated);
    logger.warn('恢复中断任务：标记为 cancelled（进程重启）', { jobId: record.jobId });
  }
  return recovered;
}

type ItemRunResult =
  | { kind: 'outcome'; item: ItemRef; outcome: AgentEnrichmentItemOutcome }
  | { kind: 'duplicate'; item: ItemRef }
  | { kind: 'cancelled'; item: ItemRef }
  | { kind: 'error'; item: ItemRef; error: ProviderError };

interface ActiveJob {
  record: AgentJobRecord;
  controller: AbortController;
  keys: string[];
  cancelRequested: { at: string } | null;
  done: Promise<void>;
  labels: ReadonlyMap<string, string>;
}

function queueKeyFor(record: AgentJobRecord, item: ItemRef): string {
  // 批次幂等由 AgentJobStore 负责；队列键再带 jobId，避免 24 小时幂等记录过期后
  // 复用同一键被 core 队列永久判为重复任务。
  return `${record.idempotencyKey}#${record.jobId}#${itemKeyOf(item)}`;
}

export function createAgentJobExecutor(options: AgentJobExecutorOptions): AgentJobExecutor {
  const now = options.now ?? (() => new Date().toISOString());
  const hash = options.hash ?? hashText;
  const active = new Map<string, ActiveJob>();

  const save = async (record: AgentJobRecord): Promise<void> => {
    await options.jobs.save(record);
  };

  const safeAudit = async (
    holder: ActiveJob,
    label: string,
    work: () => Promise<unknown>,
  ): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch (error) {
      options.logger.error('审计写入失败，条目结果标记为待核查', {
        jobId: holder.record.jobId,
        item: label,
        reason: (error as Error).message,
      });
      return false;
    }
  };

  const applyOutcome = async (holder: ActiveJob, result: ItemRunResult): Promise<void> => {
    const record = holder.record;
    const label = holder.labels.get(itemKeyOf(result.item)) ?? result.item.itemKey;
    const auditLabel = itemKeyOf(result.item);
    let itemResult: AgentJobItemResult;
    let auditFailed = false;

    if (result.kind === 'duplicate') {
      itemResult = {
        item: result.item,
        status: 'success',
        provider: null,
        errors: [],
        note: '相同幂等键的任务仍在队列中，已跳过重复执行',
      };
    } else if (result.kind === 'cancelled') {
      itemResult = {
        item: result.item,
        status: 'cancelled',
        provider: null,
        errors: [],
        note: '任务已取消（未写入，未确认的结果请先查询变更）',
      };
    } else if (result.kind === 'error') {
      itemResult = {
        item: result.item,
        status: 'failed',
        provider: result.error.provider,
        errors: [result.error],
        note: result.error.message,
      };
    } else {
      const { outcome } = result;
      itemResult = {
        item: result.item,
        status: outcome.status,
        provider: outcome.provider,
        errors: outcome.errors,
        note: outcome.note,
      };

      for (const attempt of outcome.attempts) {
        auditFailed =
          !(await safeAudit(holder, auditLabel, () =>
            options.activity.record({
              actor: 'agent',
              clientId: record.clientId,
              requestId: record.requestId,
              jobId: record.jobId,
              operationId: null,
              kind: 'provider_attempt',
              libraryId: result.item.libraryId,
              itemKey: result.item.itemKey,
              summary: `来源尝试：${attempt.provider}（${attempt.status}）`,
              details: {
                provider: attempt.provider,
                status: attempt.status,
                note: attempt.note,
                errorCode: attempt.error?.code ?? null,
              },
            }),
          )) || auditFailed;
      }

      const skipped = outcome.status === 'not_found' || outcome.operations.length === 0;
      if (skipped) {
        auditFailed =
          !(await safeAudit(holder, auditLabel, () =>
            options.activity.record({
              actor: 'agent',
              clientId: record.clientId,
              requestId: record.requestId,
              jobId: record.jobId,
              operationId: null,
              kind: 'item_skipped',
              libraryId: result.item.libraryId,
              itemKey: result.item.itemKey,
              summary: `条目未写入：${outcome.note ?? outcome.status}`,
              details: {
                status: outcome.status,
                provider: outcome.provider,
                itemType: 'bibliographic',
              },
            }),
          )) || auditFailed;
      }

      for (const operation of outcome.operations) {
        const [previousHash, newHash] = await Promise.all([
          operation.previousValue ? hash(operation.previousValue) : Promise.resolve(null),
          hash(operation.newValue),
        ]);
        let operationId: string | null = null;
        const recorded = await safeAudit(holder, auditLabel, async () => {
          const operationRecord = await options.activity.recordOperation({
            item: result.item,
            field: operation.field,
            previousValueHash: previousHash,
            newValueHash: newHash,
            undoToken: operation.undoToken,
            actor: 'agent',
            clientId: record.clientId,
            requestId: record.requestId,
            jobId: record.jobId,
          });
          operationId = operationRecord.operationId;
        });
        auditFailed = auditFailed || !recorded;
        if (recorded) {
          const failedEvent = !(await safeAudit(holder, auditLabel, () =>
            options.activity.record({
              actor: 'agent',
              clientId: record.clientId,
              requestId: record.requestId,
              jobId: record.jobId,
              operationId,
              kind: 'item_changed',
              libraryId: result.item.libraryId,
              itemKey: result.item.itemKey,
              summary: `字段已写入：${operation.field}`,
              details: {
                field: operation.field,
                previousValueHash: previousHash,
                newValueHash: newHash,
                hasUndoToken: operation.undoToken !== null,
              },
            }),
          ));
          auditFailed = auditFailed || failedEvent;
        }
      }

      if (auditFailed) {
        // 写入可能已成功但审计失败：不能报告为"可安全重试的确定失败"。
        itemResult = {
          ...itemResult,
          status: itemResult.status === 'success' ? 'partial' : itemResult.status,
          note: `写入结果待核查：审计记录写入失败（${itemResult.note ?? '无来源说明'}）`,
        };
      }
    }

    const items = record.items.map((entry) =>
      itemKeyOf(entry.item) === itemKeyOf(result.item) ? itemResult : entry,
    );
    const updated: AgentJobRecord = {
      ...record,
      items,
      progress: progressFor(items, label),
      auditDegraded: record.auditDegraded || auditFailed,
    };
    holder.record = updated;
    await save(updated);
  };

  const finalize = async (holder: ActiveJob): Promise<void> => {
    const record = holder.record;
    const items = holder.cancelRequested
      ? record.items.map((item) =>
          isTerminalStatus(item.status)
            ? item
            : { ...item, status: 'cancelled' as OutcomeStatus, note: item.note ?? '任务已取消' },
        )
      : record.items;
    const finishedAt = now();
    const interruption = holder.cancelRequested
      ? { reason: 'user_cancelled', at: holder.cancelRequested.at }
      : record.interruption;
    const draft: AgentJobRecord = {
      ...record,
      items,
      status: 'running',
      finishedAt,
      progress: progressFor(items),
      interruption,
    };
    const completed: AgentJobRecord = { ...draft, status: jobStatusFor(draft) };
    holder.record = completed;
    await save(completed);

    await safeAudit(holder, 'job', () =>
      options.activity.record({
        actor: 'agent',
        clientId: completed.clientId,
        requestId: completed.requestId,
        jobId: completed.jobId,
        operationId: null,
        kind: 'job_finished',
        libraryId: null,
        itemKey: null,
        summary: `任务结束：${completed.status}（成功 ${completed.progress.succeeded} / 失败 ${completed.progress.failed} / 跳过 ${completed.progress.skipped}）`,
        details: {
          status: completed.status,
          total: completed.progress.total,
          succeeded: completed.progress.succeeded,
          failed: completed.progress.failed,
          skipped: completed.progress.skipped,
          interruption: completed.interruption?.reason ?? null,
          auditDegraded: completed.auditDegraded,
        },
      }),
    );
  };

  const runItem = async (holder: ActiveJob, item: ItemRef): Promise<ItemRunResult> => {
    const key = queueKeyFor(holder.record, item);
    holder.keys.push(key);
    const label = holder.labels.get(itemKeyOf(item)) ?? item.itemKey;
    try {
      const outcome = await options.queue.submit<AgentEnrichmentItemOutcome>({
        idempotencyKey: key,
        label,
        provider: null,
        run: (ctx) => options.enrichment.enrichItem({ item, fields: holder.record.fields }, ctx),
      });
      return { kind: 'outcome', item, outcome };
    } catch (error) {
      if (error instanceof DuplicateTaskError) return { kind: 'duplicate', item };
      if (error instanceof TaskCancelledError || isAborted(holder.controller.signal)) {
        return { kind: 'cancelled', item };
      }
      return { kind: 'error', item, error: failureFrom(error) };
    }
  };

  const start = (record: AgentJobRecord, labels: ReadonlyMap<string, string>): void => {
    const holder: ActiveJob = {
      record,
      controller: new AbortController(),
      keys: [],
      cancelRequested: null,
      done: Promise.resolve(),
      labels,
    };
    const work = async (): Promise<void> => {
      const started: AgentJobRecord = {
        ...record,
        status: 'running',
        startedAt: record.startedAt ?? now(),
        finishedAt: null,
        progress: progressFor(record.items, null),
      };
      holder.record = started;
      await save(started);
      const results = record.items.map((entry) => runItem(holder, entry.item));
      for (const result of results) {
        const settled = await result;
        await applyOutcome(holder, settled);
      }
      await finalize(holder);
    };
    holder.done = work()
      .catch((error: unknown) => {
        options.logger.error('补缺任务执行异常', {
          jobId: record.jobId,
          reason: (error as Error).message,
        });
      })
      .finally(() => {
        active.delete(record.jobId);
      });
    active.set(record.jobId, holder);
  };

  return {
    start,

    async cancel(record, reason) {
      const at = now();
      const holder = active.get(record.jobId);
      if (!holder) {
        const items = record.items.map((item) =>
          isTerminalStatus(item.status) ? item : { ...item, status: 'cancelled' as OutcomeStatus, note: reason },
        );
        const updated: AgentJobRecord = {
          ...record,
          items,
          status: 'cancelled',
          finishedAt: at,
          progress: progressFor(items),
          interruption: { reason: 'user_cancelled', at },
        };
        await save(updated);
        return updated;
      }

      holder.cancelRequested = { at };
      holder.controller.abort();
      for (const key of holder.keys) options.queue.cancel(key, reason);
      const items = holder.record.items.map((item) =>
        isTerminalStatus(item.status) ? item : { ...item, status: 'cancelled' as OutcomeStatus, note: reason },
      );
      const updated: AgentJobRecord = {
        ...holder.record,
        items,
        status: 'cancelled',
        finishedAt: at,
        progress: progressFor(items),
        interruption: { reason: 'user_cancelled', at },
      };
      holder.record = updated;
      await save(updated);
      return updated;
    },

    isActive(jobId) {
      return active.has(jobId);
    },

    async whenIdle() {
      while (active.size > 0) {
        await Promise.all([...active.values()].map((holder) => holder.done));
      }
    },
  };
}

/** 便于测试与外部调用：把 `AgentJobRecord` 直接转成视图。 */
export { toAgentJobView as toJobView };
