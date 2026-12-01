import type { JobContext, JobProgress } from '../contracts/jobs.js';
import { createJobProgress } from '../contracts/jobs.js';
import type { JobLogger } from '../contracts/logging.js';
import { ProviderFailureError } from './failure.js';
import { TaskCancelledError, isAborted, sleepWithSignal } from './cancellation.js';
import type { AppEvents, EventBus } from './events.js';
import type { RateLimiter } from './rate-limit.js';
import { withRetry } from './retry.js';
import { createProviderError } from '../contracts/errors.js';

export interface QueueTask<T = unknown> {
  /**
   * 幂等任务键。相同键在未完成期间不得重复入队，
   * 重复提交会立即以 DuplicateTaskError 拒绝，避免重复写入或重复计费。
   */
  idempotencyKey: string;
  /** 展示名，例如条目题名。 */
  label: string;
  /** 所属来源，用于限速与限流跳过；无外部请求时为 null。 */
  provider: string | null;
  /** 总尝试次数，默认 1（不重试）。 */
  attempts?: number;
  run(context: JobContext): Promise<T>;
}

export interface QueueOptions {
  logger: JobLogger;
  /** 并发上限，默认 1：同一批次内部串行，避免对来源造成突发压力。 */
  concurrency?: number;
  rateLimiter?: RateLimiter;
  events?: EventBus<AppEvents>;
  /** 注入睡眠，便于测试退避与限速而不真正等待。 */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => string;
  /** 批次级取消信号。 */
  signal?: AbortSignal;
  retryBaseDelayMs?: number;
}

export interface QueueStats extends JobProgress {
  queued: number;
  running: number;
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: number;
}

export class DuplicateTaskError extends Error {
  constructor(idempotencyKey: string) {
    super(`任务已在队列中: ${idempotencyKey}`);
    this.name = 'DuplicateTaskError';
  }
}

export interface JobQueue {
  submit<T>(task: QueueTask<T>): Promise<T>;
  cancel(idempotencyKey: string, reason?: string): void;
  cancelAll(reason?: string): void;
  stats(): QueueStats;
  /** 等待当前所有任务结束（不取消它们）。 */
  drain(): Promise<void>;
}

type TaskState = 'queued' | 'running' | 'success' | 'failed' | 'cancelled' | 'skipped';

interface Entry {
  task: QueueTask;
  jobId: string;
  state: TaskState;
  controller: AbortController;
  resolve(value: unknown): void;
  reject(error: unknown): void;
  promise: Promise<unknown>;
}

export function createJobQueue(options: QueueOptions): JobQueue {
  const logger = options.logger;
  const concurrency = Math.max(1, options.concurrency ?? 1);
  const sleep = options.sleep ?? sleepWithSignal;
  const now = options.now ?? (() => new Date().toISOString());
  const entries: Entry[] = [];
  const counters = { submitted: 0, succeeded: 0, failed: 0, skipped: 0, cancelled: 0 };
  let active = 0;
  let idleResolvers: (() => void)[] = [];

  const progress = (currentLabel: string | null): JobProgress => {
    const finished = counters.succeeded + counters.failed + counters.skipped + counters.cancelled;
    return {
      ...createJobProgress(entries.length),
      completed: finished,
      succeeded: counters.succeeded,
      failed: counters.failed,
      skipped: counters.skipped,
      currentLabel,
    };
  };

  const emitProgress = (label: string | null): void => {
    options.events?.emit('job:progress', { jobId: 'queue', progress: progress(label) });
  };

  const settle = (entry: Entry, state: TaskState, error?: unknown, value?: unknown): void => {
    if (entry.state !== 'queued' && entry.state !== 'running') return;
    const wasRunning = entry.state === 'running';
    entry.state = state;
    if (wasRunning) active -= 1;
    if (state === 'success') counters.succeeded += 1;
    else if (state === 'failed') counters.failed += 1;
    else if (state === 'skipped') counters.skipped += 1;
    else if (state === 'cancelled') counters.cancelled += 1;

    options.events?.emit('job:finished', {
      jobId: entry.jobId,
      // skipped 表示“本次没有真正执行”（例如来源限流）；它不是失败，
      // 也不能丢弃这个区别，否则事件订阅方会把“跳过”显示成错误。
      status: state === 'success' ? 'success' : state === 'cancelled' ? 'cancelled' : state === 'skipped' ? 'not_requested' : 'failed',
    });

    if (state === 'success') entry.resolve(value);
    else entry.reject(error);

    emitProgress(null);
    pump();
    if (active === 0 && entries.every((item) => item.state !== 'queued')) {
      const resolvers = idleResolvers;
      idleResolvers = [];
      for (const resolve of resolvers) resolve();
    }
  };

  const runEntry = async (entry: Entry): Promise<void> => {
    const { task } = entry;
    const jobId = entry.jobId;
    const signal = options.signal
      ? AbortSignal.any([entry.controller.signal, options.signal])
      : entry.controller.signal;

    const context: JobContext = {
      jobId,
      signal,
      logger: logger.child(task.provider ?? 'task'),
      now,
      reportProgress(update) {
        options.events?.emit('job:progress', { jobId, progress: { ...progress(task.label), ...update } });
      },
    };

    try {
      if (task.provider) {
        const limiter = options.rateLimiter;
        if (limiter?.isBlocked(task.provider)) {
          options.events?.emit('provider:skipped', {
            provider: task.provider,
            reason: '该来源已限流，当前批次跳过',
          });
          settle(
            entry,
            'skipped',
            new ProviderFailureError(
              createProviderError({
                message: '来源已限流，当前批次跳过该来源',
                status: 429,
                provider: task.provider,
              }),
            ),
          );
          return;
        }
        const delay = limiter?.delayFor(task.provider) ?? 0;
        if (delay > 0) await sleep(delay, signal);
        limiter?.record(task.provider);
      }

      const value = await withRetry(
        async () => {
          if (isAborted(signal)) throw new TaskCancelledError();
          return task.run(context);
        },
        {
          attempts: task.attempts ?? 1,
          baseDelayMs: options.retryBaseDelayMs ?? 1200,
          signal,
          provider: task.provider,
          sleep,
          onRetry: ({ attempt, delayMs }) => {
            logger.warn('任务失败，准备重试', { jobId, attempt, delayMs, label: task.label });
          },
        },
      );
      settle(entry, 'success', undefined, value);
    } catch (error) {
      if (error instanceof TaskCancelledError || isAborted(signal)) {
        options.events?.emit('job:cancelled', { jobId, reason: '任务已取消' });
        settle(entry, 'cancelled', error);
        return;
      }
      logger.error('任务失败', { jobId, label: task.label, provider: task.provider, error });
      settle(entry, 'failed', error);
    }
  };

  const pump = (): void => {
    if (isAborted(options.signal)) {
      for (const entry of entries) {
        if (entry.state === 'queued') {
          entry.controller.abort();
          settle(entry, 'cancelled', new TaskCancelledError());
        }
      }
      return;
    }
    for (const entry of entries) {
      if (active >= concurrency) break;
      if (entry.state !== 'queued') continue;
      entry.state = 'running';
      active += 1;
      options.events?.emit('job:started', { jobId: entry.jobId, total: entries.length });
      emitProgress(entry.task.label);
      void runEntry(entry);
    }
  };

  return {
    submit<T>(task: QueueTask<T>): Promise<T> {
      // 只有“未结束”的任务才构成重复；已成功/已取消/已跳过的键可以再次提交，
      // 否则同一篇文献在一个长会话里永远无法重新补全。
      if (
        entries.some(
          (entry) =>
            entry.task.idempotencyKey === task.idempotencyKey &&
            (entry.state === 'queued' || entry.state === 'running'),
        )
      ) {
        return Promise.reject(new DuplicateTaskError(task.idempotencyKey));
      }
      counters.submitted += 1;
      const controller = new AbortController();
      let resolveFn: (value: unknown) => void = () => undefined;
      let rejectFn: (error: unknown) => void = () => undefined;
      const promise = new Promise<unknown>((resolve, reject) => {
        resolveFn = resolve;
        rejectFn = reject;
      });
      const entry: Entry = {
        task: task as QueueTask,
        jobId: `${task.idempotencyKey}#${counters.submitted}`,
        state: 'queued',
        controller,
        resolve: resolveFn,
        reject: rejectFn,
        promise,
      };
      entries.push(entry);
      pump();
      return promise as Promise<T>;
    },
    cancel(idempotencyKey, reason = '任务已取消') {
      for (const entry of entries) {
        if (entry.task.idempotencyKey !== idempotencyKey) continue;
        if (entry.state !== 'queued' && entry.state !== 'running') continue;
        entry.controller.abort();
        if (entry.state === 'queued') {
          options.events?.emit('job:cancelled', { jobId: entry.jobId, reason });
          settle(entry, 'cancelled', new TaskCancelledError(reason));
        }
      }
    },
    cancelAll(reason = '任务已取消') {
      for (const entry of entries) {
        if (entry.state === 'queued' || entry.state === 'running') {
          entry.controller.abort();
          if (entry.state === 'queued') {
            options.events?.emit('job:cancelled', { jobId: entry.jobId, reason });
            settle(entry, 'cancelled', new TaskCancelledError(reason));
          }
        }
      }
    },
    stats(): QueueStats {
      const base = progress(null);
      return {
        ...base,
        queued: entries.filter((entry) => entry.state === 'queued').length,
        running: entries.filter((entry) => entry.state === 'running').length,
        succeeded: counters.succeeded,
        failed: counters.failed,
        skipped: counters.skipped,
        cancelled: counters.cancelled,
      };
    },
    drain() {
      if (active === 0 && entries.every((entry) => entry.state !== 'queued')) return Promise.resolve();
      return new Promise<void>((resolve) => {
        idleResolvers.push(resolve);
        pump();
      });
    },
  };
}
