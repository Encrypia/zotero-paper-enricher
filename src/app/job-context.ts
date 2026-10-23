import type { JobContext, JobProgress } from '../contracts/jobs.js';
import { createJobProgress } from '../contracts/jobs.js';
import type { JobLogger } from '../contracts/logging.js';
import type { EventBus, AppEvents } from '../core/events.js';

export interface JobContextFactoryOptions {
  logger: JobLogger;
  events?: EventBus<AppEvents>;
  now?: () => string;
  /** 进程内递增序号，保证 jobId 唯一且可读。 */
  sequence?: () => number;
}

let globalSequence = 0;

const noop = (): void => undefined;

/** 进度合并：只覆盖显式给出的字段，其余保留。 */
function mergeProgress(current: JobProgress, update: Partial<JobProgress>): JobProgress {
  return { ...current, ...update };
}

/**
 * 创建任务上下文。
 *
 * UI 控制器注入本工厂：同一 jobId 的进度事件会经事件总线广播，
 * 便于窗口在任务运行期间显示进度（`bindJobEvents`）。
 */
export function createJobContextFactory(options: JobContextFactoryOptions) {
  const now = options.now ?? (() => new Date().toISOString());
  const sequence = options.sequence ?? (() => {
    globalSequence += 1;
    return globalSequence;
  });

  return function createContext(
    jobId: string,
    signal: AbortSignal,
    onProgress?: (update: Partial<JobProgress>) => void,
    total = 0,
  ): JobContext {
    let progress = createJobProgress(total);
    const logger = options.logger.child(`job.${jobId}`);
    return {
      jobId: `${jobId}-${sequence()}`,
      signal,
      logger,
      reportProgress(update) {
        progress = mergeProgress(progress, update);
        onProgress?.(progress);
        options.events?.emit('job:progress', { jobId, progress });
      },
      now,
    };
  };
}

/** 供适配器使用的最小日志器（无事件总线依赖）。 */
export function silentContext(jobId: string, logger: JobLogger, now: () => string): JobContext {
  const controller = new AbortController();
  return {
    jobId,
    signal: controller.signal,
    logger,
    reportProgress: noop,
    now,
  };
}
