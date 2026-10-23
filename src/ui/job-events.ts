import type { EventBus } from '../core/events.js';
import type { AppEvents } from '../core/events.js';
import type { JobProgress } from '../contracts/jobs.js';
import { createJobProgress } from '../contracts/jobs.js';
import type { OutcomeStatus } from '../contracts/status.js';

/**
 * 订阅 core 的 job:* 事件，把任务进度折算成界面可渲染的进度模型。
 * 只处理与本窗口当前 jobId 匹配的事件；其他任务的事件忽略。
 */
export interface JobProgressModel {
  jobId: string | null;
  progress: JobProgress;
  status: OutcomeStatus | null;
  cancelled: boolean;
  /** 最近一次事件名，便于调试与测试。 */
  lastEvent: 'job:started' | 'job:progress' | 'job:finished' | 'job:cancelled' | null;
}

export function createJobProgressModel(jobId: string | null): JobProgressModel {
  return {
    jobId,
    progress: createJobProgress(0),
    status: null,
    cancelled: false,
    lastEvent: null,
  };
}

export type JobEventAction =
  | { type: 'job:started'; payload: AppEvents['job:started'] }
  | { type: 'job:progress'; payload: AppEvents['job:progress'] }
  | { type: 'job:finished'; payload: AppEvents['job:finished'] }
  | { type: 'job:cancelled'; payload: AppEvents['job:cancelled'] };

export function reduceJobEvent(state: JobProgressModel, action: JobEventAction): JobProgressModel {
  const jobId = state.jobId;
  if (!jobId || action.payload.jobId !== jobId) return state;
  switch (action.type) {
    case 'job:started':
      return {
        ...state,
        progress: createJobProgress(action.payload.total),
        status: 'running',
        cancelled: false,
        lastEvent: 'job:started',
      };
    case 'job:progress':
      return {
        ...state,
        progress: { ...state.progress, ...action.payload.progress },
        status: 'running',
        lastEvent: 'job:progress',
      };
    case 'job:finished':
      return { ...state, status: action.payload.status, lastEvent: 'job:finished' };
    case 'job:cancelled':
      return { ...state, cancelled: true, status: 'cancelled', lastEvent: 'job:cancelled' };
    default:
      return state;
  }
}

export function bindJobEvents(
  bus: EventBus<AppEvents>,
  getJobId: () => string | null,
  onChange: (state: JobProgressModel) => void,
): () => void {
  let state = createJobProgressModel(getJobId());
  const apply = (action: JobEventAction): void => {
    const currentJobId = getJobId();
    if (state.jobId !== currentJobId) state = { ...createJobProgressModel(currentJobId), progress: state.progress };
    const next = reduceJobEvent(state, action);
    if (next === state) return;
    state = next;
    onChange(state);
  };
  const unsubscribers = [
    bus.on('job:started', (payload) => apply({ type: 'job:started', payload })),
    bus.on('job:progress', (payload) => apply({ type: 'job:progress', payload })),
    bus.on('job:finished', (payload) => apply({ type: 'job:finished', payload })),
    bus.on('job:cancelled', (payload) => apply({ type: 'job:cancelled', payload })),
  ];
  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
}
