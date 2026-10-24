/**
 * `AbortController` 兜底实现。
 *
 * Zotero 插件的 bootstrap 沙箱里没有 `AbortController`（实测报
 * "AbortController is not defined"），而任务队列、取消与 13 的任务上下文都依赖它。
 * 这里在启动最早期补一个最小实现，覆盖本项目用到的子集：
 * `controller.abort()`、`signal.aborted`、`signal.reason`、
 * `addEventListener('abort')` / `removeEventListener`、`signal.throwIfAborted()`、
 * 以及 `AbortSignal.any([...])`。
 *
 * 只做兜底，不改变已有行为：原生可用时原样保留。
 */

interface MinimalSignal {
  aborted: boolean;
  reason: unknown;
  onabort: ((event: unknown) => void) | null;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
  throwIfAborted(): void;
}

class FallbackSignal implements MinimalSignal {
  aborted = false;
  reason: unknown = undefined;
  onabort: ((event: unknown) => void) | null = null;
  private readonly listeners = new Set<(event: unknown) => void>();

  addEventListener(type: string, listener: (event: unknown) => void): void {
    if (type === 'abort') this.listeners.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    if (type === 'abort') this.listeners.delete(listener);
  }

  throwIfAborted(): void {
    if (this.aborted) throw this.reason ?? new Error('signal is aborted');
  }

  /** 仅供兜底实现内部触发；原生 AbortSignal 没有这个方法。 */
  emitAbort(reason: unknown): void {
    if (this.aborted) return;
    this.aborted = true;
    this.reason = reason;
    const event = { type: 'abort', target: this };
    try {
      this.onabort?.(event);
    } catch {
      // 订阅者异常不影响其它订阅者。
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // 同上。
      }
    }
  }
}

class FallbackController {
  readonly signal = new FallbackSignal();

  abort(reason?: unknown): void {
    this.signal.emitAbort(reason);
  }
}

/** `AbortSignal.any` 的最小实现：任一信号中断即中断。 */
export function anySignal(signals: Array<{ aborted: boolean; addEventListener?: unknown }>): FallbackSignal {
  const controller = new FallbackController();
  const sources = Array.isArray(signals) ? signals : [];
  for (const source of sources) {
    if (source?.aborted) {
      controller.abort();
      return controller.signal;
    }
  }
  for (const source of sources) {
    const subscribe = source?.addEventListener as
      | ((type: string, listener: () => void) => void)
      | undefined;
    if (typeof subscribe === 'function') subscribe.call(source, 'abort', () => controller.abort());
  }
  return controller.signal;
}

/** 供测试直接构造兜底实例，不依赖全局状态。 */
export function createFallbackController(): {
  signal: FallbackSignal;
  abort(reason?: unknown): void;
} {
  return new FallbackController();
}

export { FallbackSignal };

let installed = false;

/** 幂等：原生存在时什么都不做。返回是否安装了兜底实现。 */
export function ensureAbortController(): boolean {
  if (installed) return false;
  const scope = globalThis as unknown as Record<string, unknown>;
  const hasController = typeof scope.AbortController === 'function';
  const hasSignal = typeof scope.AbortSignal === 'function';
  if (hasController && hasSignal) {
    installed = true;
    return false;
  }
  if (!hasController) scope.AbortController = FallbackController;
  if (!hasSignal) {
    (FallbackSignal as unknown as Record<string, unknown>).any = anySignal;
    scope.AbortSignal = FallbackSignal;
  } else {
    const signalCtor = scope.AbortSignal as unknown as Record<string, unknown>;
    if (typeof signalCtor.any !== 'function') signalCtor.any = anySignal;
  }
  installed = true;
  return true;
}
