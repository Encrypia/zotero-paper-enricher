import type { CollectionRef, ItemRef } from './identity.js';
import type { JobLogger } from './logging.js';
import type { OutcomeStatus } from './status.js';

/** 任务范围。默认只处理所选条目；整库扫描不是默认行为。 */
export type JobScopeKind = 'selected_items' | 'collection' | 'single_item';

export interface JobScope {
  kind: JobScopeKind;
  itemRefs: ItemRef[];
  collection: CollectionRef | null;
  includeSubcollections: boolean;
}

export interface JobProgress {
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  /** 当前处理对象的展示名（题名），空闲为 null。 */
  currentLabel: string | null;
}

export interface Job {
  id: string;
  /**
   * 幂等键：相同键的未完成任务不得重复入队。
   * 约定格式为 scope + 条目键 + 处理项 + 材料哈希，由调用方构造。
   */
  idempotencyKey: string;
  status: OutcomeStatus;
  scope: JobScope;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  progress: JobProgress;
  cancelled: boolean;
}

/**
 * 传给所有异步服务的任务上下文：取消信号、日志器、进度上报与可注入的时钟。
 */
export interface JobContext {
  jobId: string;
  signal: AbortSignal;
  logger: JobLogger;
  reportProgress(update: Partial<JobProgress>): void;
  /** 返回 ISO 8601 时间；测试可注入固定时钟。 */
  now(): string;
}

export function createJobProgress(total: number): JobProgress {
  return {
    total: Math.max(0, Math.trunc(total)),
    completed: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    currentLabel: null,
  };
}

export function createJobScope(patch: Partial<JobScope> = {}): JobScope {
  return {
    kind: patch.kind ?? 'selected_items',
    itemRefs: patch.itemRefs ?? [],
    collection: patch.collection ?? null,
    includeSubcollections: patch.includeSubcollections ?? false,
  };
}

export function isJobFinished(job: Job): boolean {
  return job.status !== 'not_requested' && job.status !== 'running';
}
