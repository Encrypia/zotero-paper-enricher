/**
 * 按来源限速。
 *
 * 0.1.6 的行为在此保留：同一来源的请求之间保持最小间隔；
 * 429 命中后当前批次跳过该来源，而不是立即重试。
 */
export interface RateLimiter {
  /** 距离下次可请求还需等待的毫秒数；0 表示可立即请求。 */
  delayFor(provider: string): number;
  /** 记录一次实际请求。 */
  record(provider: string): void;
  /** 该来源当前是否处于限流跳过状态。 */
  isBlocked(provider: string): boolean;
  /** 标记来源限流，until 为毫秒时间戳。 */
  block(provider: string, untilMs: number): void;
  /** 清除全部限流状态（新批次开始时调用）。 */
  clear(): void;
}

export interface RateLimiterOptions {
  /** 同一来源两次请求之间的最小间隔。 */
  minIntervalMs: number;
  /** 命中限流后跳过该来源的时长。 */
  blockDurationMs?: number;
  now?: () => number;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const now = options.now ?? (() => Date.now());
  const lastRequestAt = new Map<string, number>();
  const blockedUntil = new Map<string, number>();
  const blockDurationMs = options.blockDurationMs ?? 5 * 60_000;

  return {
    delayFor(provider) {
      const last = lastRequestAt.get(provider);
      if (last === undefined) return 0;
      const elapsed = now() - last;
      return elapsed >= options.minIntervalMs ? 0 : options.minIntervalMs - elapsed;
    },
    record(provider) {
      lastRequestAt.set(provider, now());
    },
    isBlocked(provider) {
      const until = blockedUntil.get(provider);
      if (until === undefined) return false;
      if (now() >= until) {
        blockedUntil.delete(provider);
        return false;
      }
      return true;
    },
    block(provider, untilMs) {
      blockedUntil.set(provider, untilMs > now() ? untilMs : now() + blockDurationMs);
    },
    clear() {
      lastRequestAt.clear();
      blockedUntil.clear();
    },
  };
}
