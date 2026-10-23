import type { JobContext, JobProgress } from '../jobs.js';
import { createJobProgress } from '../jobs.js';
import { createNullLogger, type JobLogger } from '../logging.js';
import { FIXTURE_TIME } from './fixtures.js';

export interface MockJobContext extends JobContext {
  /** 测试用：查看累计上报的进度更新。 */
  readonly progressUpdates: Partial<JobProgress>[];
  /** 测试用：触发取消。 */
  cancel(): void;
}

/** 离线测试用的任务上下文：固定时钟、空日志器、可手动取消。 */
export function createMockJobContext(patch: Partial<JobContext> = {}): MockJobContext {
  const controller = new AbortController();
  const progressUpdates: Partial<JobProgress>[] = [];
  const logger: JobLogger = patch.logger ?? createNullLogger();
  return {
    jobId: patch.jobId ?? 'mock-job',
    signal: patch.signal ?? controller.signal,
    logger,
    now: patch.now ?? (() => FIXTURE_TIME),
    reportProgress(update) {
      progressUpdates.push(update);
      patch.reportProgress?.(update);
    },
    progressUpdates,
    cancel() {
      controller.abort();
    },
  };
}

export { createJobProgress };
