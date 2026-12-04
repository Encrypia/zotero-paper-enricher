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
  /** 当前阶段的界面文案（如「扫描选中文献引用关系」）；没有阶段时为空。 */
  phaseLabel?: string | null;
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
  /** v1.2.0：进程重启导致中断时记录原因；正常结束为 null。 */
  interruption?: JobInterruption | null;
}

/** 任务中断原因。进程重启不等于用户取消，也不等于写入失败。 */
export type JobInterruptionReason = 'process_restart' | 'user_cancelled' | 'timeout' | 'unknown';

export interface JobInterruption {
  reason: JobInterruptionReason;
  at: string;
  /** 中断时已完成的条目数，便于续跑判断。 */
  completedCount: number;
}

/**
 * 进程重启后未完成任务的处理约定（v1.2.0）：
 * 标记为 `cancelled` 并带 `interruption.reason='process_restart'`，
 * 不得标为 failed（会被误当可重试的确定失败），也不得自动续跑。
 */
export function interruptedByRestart(completedCount: number, at: string): JobInterruption {
  return { reason: 'process_restart', at, completedCount };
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
  /**
   * 为 true 时禁止“读 PDF 前先比对题名/DOI”这一步（补全窗口未勾选「全文」时设置）。
   *
   * 只影响身份核对：PDF 排序仍可解析版面，但不做条目身份比对；
   * 需要核对才能读取正文的通道（如摘要的本地 PDF 兜底）直接跳过。
   */
  skipPdfIdentity?: boolean;
}

export function createJobProgress(total: number): JobProgress {
  return {
    total: Math.max(0, Math.trunc(total)),
    completed: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    currentLabel: null,
    phaseLabel: null,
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
