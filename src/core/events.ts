import type { JobProgress } from '../contracts/jobs.js';
import type { OutcomeStatus } from '../contracts/status.js';

/** 应用内事件。UI 通过订阅这些事件更新界面，不直接依赖模块实现。 */
export interface AppEvents {
  'job:started': { jobId: string; total: number };
  'job:progress': { jobId: string; progress: JobProgress };
  'job:finished': { jobId: string; status: OutcomeStatus };
  'job:cancelled': { jobId: string; reason: string };
  'module:registered': { moduleId: string };
  'module:started': { moduleId: string };
  'module:stopped': { moduleId: string };
  'provider:skipped': { provider: string; reason: string };
  /** 任一显式状态机发生转移；订阅它可得到完整状态时间线，排障不再靠猜。 */
  'state:transition': { machine: string; from: string; to: string; event: string; at: string };
}

export type EventName = keyof AppEvents;

export type EventHandler<E> = (payload: E) => void;

export interface EventBus<E extends object> {
  on<K extends keyof E>(event: K, handler: EventHandler<E[K]>): () => void;
  off<K extends keyof E>(event: K, handler: EventHandler<E[K]>): void;
  emit<K extends keyof E>(event: K, payload: E[K]): void;
  listenerCount(event: keyof E): number;
  clear(): void;
}

export interface EventBusOptions {
  /** 订阅者抛错时的处理；默认忽略，绝不让一个订阅者影响其他订阅者。 */
  onHandlerError?: (error: unknown, event: string) => void;
}

/**
 * 同步事件总线。
 * 约束：emit 期间新增的订阅者不会收到本次事件；单个订阅者抛错不影响其他订阅者。
 */
export function createEventBus<E extends object>(
  options: EventBusOptions = {},
): EventBus<E> {
  const handlers = new Map<keyof E, Set<EventHandler<never>>>();

  return {
    on(event, handler) {
      let set = handlers.get(event);
      if (!set) {
        set = new Set();
        handlers.set(event, set);
      }
      set.add(handler as EventHandler<never>);
      return () => {
        handlers.get(event)?.delete(handler as EventHandler<never>);
      };
    },
    off(event, handler) {
      handlers.get(event)?.delete(handler as EventHandler<never>);
    },
    emit(event, payload) {
      const set = handlers.get(event);
      if (!set) return;
      for (const handler of [...set]) {
        try {
          (handler as EventHandler<E[typeof event]>)(payload);
        } catch (error) {
          options.onHandlerError?.(error, String(event));
        }
      }
    },
    listenerCount(event) {
      return handlers.get(event)?.size ?? 0;
    },
    clear() {
      handlers.clear();
    },
  };
}
