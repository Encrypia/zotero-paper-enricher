import type { JobContext } from '../contracts/jobs.js';
import type { ItemRef } from '../contracts/identity.js';
import type { PdfIdentityAnswer, PdfIdentityPrompt } from './adapters/pdf-identity-dialog.js';
import type { PdfIdentityIssue } from './adapters/pdf-issues.js';

export interface PdfConfirmationOutcome {
  ok: boolean;
  message: string;
  hasPdf?: boolean;
  createdItems?: ItemRef[];
}

export interface PdfConfirmationTask {
  /** 去重键：同一条目同一份 PDF 只排一次，避免重复弹窗。 */
  id: string;
  item: ItemRef;
  issue: PdfIdentityIssue;
  /** 用户选完之后才执行：拆分 / 人工符合 / 删除 / 保持现状。 */
  apply(answer: PdfIdentityAnswer, ctx: JobContext): Promise<PdfConfirmationOutcome>;
}

export interface PdfConfirmationQueue {
  /** 入队；`queued=false` 表示同一条目已有相同请求在排队。 */
  enqueue(task: PdfConfirmationTask): { queued: boolean; position: number };
  /** 还在排队的数量（不含正在弹窗的那一个）。 */
  pending(): number;
  /** 队列清空且当前窗口已处理完时 resolve，供测试与退出流程使用。 */
  idle(): Promise<void>;
}

export interface PdfConfirmationQueueOptions {
  ask: PdfIdentityPrompt;
  /** 每个任务独立上下文：补全批次被停止或取消时，已排队的确认仍然由用户自己结束。 */
  createContext(id: string): JobContext;
  onSettled?(task: PdfConfirmationTask, outcome: PdfConfirmationOutcome | null, error: unknown): void;
  /** 用户选「稍后处理」：任务已重新排到队尾（position 为 1 起的队列位置）。 */
  onDeferred?(task: PdfConfirmationTask, position: number): void;
  /** 每个任务本次运行最多被「稍后处理」几次；默认 3（首次 + 重新排队 2 次）。 */
  maxDeferrals?: number;
}

/**
 * 待确认 PDF 的串行队列。
 *
 * 补全流程不再等用户点窗口：核对不通过时把请求丢进这个队列就继续跑下一条，
 * 窗口在这里一条一条弹（同一时间只有一个窗口，避免叠成一堆看不见的对话框）。
 */
export function createPdfConfirmationQueue(options: PdfConfirmationQueueOptions): PdfConfirmationQueue {
  const waiting: PdfConfirmationTask[] = [];
  const known = new Set<string>();
  /** 每个任务本次运行已「稍后处理」的次数：用完上限后保留待确认状态，不再重复弹。 */
  const deferrals = new Map<string, number>();
  const maxDeferrals = Math.max(1, options.maxDeferrals ?? 3);
  let running = false;
  let idleWaiters: Array<() => void> = [];

  const wake = (): void => {
    if (running || waiting.length) return;
    const listeners = idleWaiters;
    idleWaiters = [];
    for (const listener of listeners) listener();
  };

  /**
   * 观察者异常隔离。
   *
   * `onSettled` 是给调用方记状态/写日志的回调；它抛错只会打断 drain 循环，
   * 让后面已排队的确认永远不再弹窗。这里吞掉异常，队列继续。
   */
  const settle = (task: PdfConfirmationTask, outcome: PdfConfirmationOutcome | null, error: unknown): void => {
    try {
      options.onSettled?.(task, outcome, error);
    } catch {
      // 队列的职责是继续处理下一条，不因观察者失败而停摆。
    }
  };

  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      while (waiting.length) {
        const task = waiting.shift()!;
        const ctx = options.createContext(`pdf-confirm-${task.item.itemKey}`);
        try {
          const answer = await options.ask(task.issue, ctx);
          if (answer === 'defer' && !ctx.signal.aborted) {
            const attempts = (deferrals.get(task.id) ?? 0) + 1;
            if (attempts < maxDeferrals) {
              deferrals.set(task.id, attempts);
              try {
                options.onDeferred?.(task, waiting.length + 1);
              } catch {
                // 观察者异常不影响队列。
              }
              waiting.push(task);
              continue;
            }
            // 多次「稍后处理」后本次不再弹：保留待确认状态，不当作已处理。
            deferrals.delete(task.id);
            settle(task, null, null);
            continue;
          }
          deferrals.delete(task.id);
          const outcome = ctx.signal.aborted ? null : await task.apply(answer, ctx);
          settle(task, outcome, null);
        } catch (error) {
          settle(task, null, error);
        } finally {
          known.delete(task.id);
        }
      }
    } finally {
      running = false;
      wake();
    }
  };

  return {
    enqueue(task) {
      /** 正在弹窗的那一个也占一个位置，让「第 N 位」和用户看到的顺序一致。 */
      const offset = running ? 1 : 0;
      const existing = waiting.findIndex(entry => entry.id === task.id);
      if (known.has(task.id)) return { queued: false, position: existing + 1 + offset };
      known.add(task.id);
      waiting.push(task);
      const position = waiting.length + offset;
      void run();
      return { queued: true, position };
    },
    pending: () => waiting.length,
    idle() {
      if (!running && !waiting.length) return Promise.resolve();
      return new Promise<void>(resolve => { idleWaiters.push(resolve); });
    },
  };
}
