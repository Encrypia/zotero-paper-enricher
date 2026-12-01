/**
 * 单飞（single-flight）任务：同一时刻只允许一个执行实例。
 *
 * 背景：项目里出现过四套各自实现的“同时只跑一个”逻辑——
 * 云同步的 `running` Promise、笔记镜像的 `pushing/pushAgain`、
 * 机构下载的 `active/epoch`、PDF 确认队列的 `running`。
 * 它们的语义不同（共享同一结果 / 拒绝新请求 / 合并为一次后续执行），
 * 但都重复处理 busy 判断与清理；这里把三种语义显式化。
 *
 * 不负责取消：取消属于各业务（AbortSignal 由调用方持有），
 * 这里只保证“同一时刻一个执行实例”并让调用方知道当前是否繁忙。
 */

/** 单飞语义的取值集合；文档生成与外部校验都以它为准。 */
export const EXCLUSIVE_MODES = ['share', 'reject', 'coalesce'] as const;

/** 单飞语义。 */
export type ExclusiveMode =
  /** 已有执行时，调用方拿到同一个进行中的 Promise。 */
  | 'share'
  /** 已有执行时，立即拒绝（默认 `ExclusiveBusyError`）。 */
  | 'reject'
  /** 已有执行时，立即返回调用方给的占位结果，并通知调用方安排后续一次。 */
  | 'coalesce';

export class ExclusiveBusyError extends Error {
  constructor(message = '任务已在运行') {
    super(message);
    this.name = 'ExclusiveBusyError';
  }
}

export interface ExclusiveTaskOptions {
  readonly mode: ExclusiveMode;
  /** reject 模式使用的错误；缺省 `ExclusiveBusyError`。 */
  readonly busy?: () => Error;
  /** coalesce 模式被合并时回调（例如置“还有脏数据，稍后再推”的标记）。 */
  readonly onCoalesce?: () => void;
  /** 每次执行结束（成功或失败）后回调；用于调用方安排补跑或清理。 */
  readonly onSettled?: () => void;
}

export interface ExclusiveTask<T> {
  readonly mode: ExclusiveMode;
  busy(): boolean;
  /**
   * 执行一次。
   *
   * - share：进行中返回同一个 Promise；
   * - reject：进行中直接拒绝；
   * - coalesce：进行中立即返回 `coalescedValue()`（必须提供），并触发 `onCoalesce`。
   */
  run(work: () => Promise<T>, coalescedValue?: () => T): Promise<T>;
  /** 等待当前执行结束（失败也视为结束），不取消。 */
  idle(): Promise<void>;
}

export function createExclusiveTask<T>(options: ExclusiveTaskOptions): ExclusiveTask<T> {
  let current: Promise<T> | null = null;

  const task: ExclusiveTask<T> = {
    mode: options.mode,
    busy: () => current !== null,
    run(work, coalescedValue) {
      if (current) {
        if (options.mode === 'share') return current;
        if (options.mode === 'reject') {
          return Promise.reject((options.busy ?? (() => new ExclusiveBusyError()))());
        }
        if (!coalescedValue) {
          // 编程错误：coalesce 模式必须给出“这次被合并”的占位结果。
          throw new TypeError('coalesce 模式必须提供 coalescedValue');
        }
        options.onCoalesce?.();
        return Promise.resolve(coalescedValue());
      }
      // 先用微任务推迟 work，保证 finally 清理发生在 current 赋值之后
      // （否则 work 同步抛错时 current 会被残留成已完成的 Promise）。
      const started = Promise.resolve().then(work);
      current = started;
      void started
        .finally(() => {
          current = null;
          options.onSettled?.();
        })
        .catch(() => undefined);
      return started;
    },
    async idle() {
      while (current) {
        try {
          await current;
        } catch {
          // 调用方只等“结束”，执行失败由 run() 的返回值处理。
        }
      }
    },
  };
  return task;
}
