import type { StorageBackend } from '../modules/storage/backend.js';

/**
 * 撤销快照与审计日志的保留期。
 *
 * 为什么需要：`undo` 每条都存一份「写入前 / 写入后」的**完整记录副本**，`citations` 的一次
 * 写入就是整份引文关系图。真实使用一周就攒到 17.9 MB（引文 9.8 MB + 指标 7.4 MB），
 * 而文件后端每次读写都要整份 parse/clone/序列化，越攒越慢。
 *
 * 清理只删 `undo` 与 `history`，**不动 `records`**：引文关系、指标、摘要、简记等业务数据
 * 一条都不会少。代价只是「超过保留期的旧写入不能再撤销」。
 */
export const UNDO_RETENTION_DAYS = 7;
export const HISTORY_RETENTION_DAYS = 90;

export interface PruneOutcome {
  undo: number;
  history: number;
}

export async function pruneExpiredHistory(options: {
  backend: Pick<StorageBackend, 'pruneHistory'>;
  now: () => string;
  undoDays?: number;
  historyDays?: number;
  logger?: { debug(message: string, detail?: Record<string, unknown>): void; warn(message: string, detail?: Record<string, unknown>): void };
}): Promise<PruneOutcome> {
  const prune = options.backend.pruneHistory;
  if (typeof prune !== 'function') return { undo: 0, history: 0 };
  const daysBefore = (days: number): string =>
    new Date(Date.parse(options.now()) - days * 24 * 60 * 60 * 1000).toISOString();
  const undoBefore = daysBefore(options.undoDays ?? UNDO_RETENTION_DAYS);
  const historyBefore = daysBefore(options.historyDays ?? HISTORY_RETENTION_DAYS);
  try {
    const outcome = await prune.call(options.backend, { undoBefore, historyBefore });
    if (outcome.undo || outcome.history) {
      options.logger?.debug('已清理过期的撤销快照与审计日志', {
        undo: outcome.undo,
        history: outcome.history,
        undoBefore,
        historyBefore,
      });
    }
    return outcome;
  } catch (error) {
    options.logger?.warn('清理过期撤销快照失败（不影响使用）', {
      error: error instanceof Error ? error.message : String(error),
    });
    return { undo: 0, history: 0 };
  }
}
