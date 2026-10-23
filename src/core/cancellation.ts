/** 取消信号相关的统一处理。所有异步服务都必须响应取消。 */
export class TaskCancelledError extends Error {
  constructor(message = '任务已取消') {
    super(message);
    this.name = 'TaskCancelledError';
  }
}

export function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** 已取消时立即抛出，避免继续发起后续请求。 */
export function throwIfAborted(signal: AbortSignal | undefined, message?: string): void {
  if (isAborted(signal)) throw new TaskCancelledError(message);
}

/** 等待一段时间；期间收到取消信号则立即以取消错误结束等待。 */
export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (isAborted(signal)) {
      reject(new TaskCancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new TaskCancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
