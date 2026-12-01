import type { LifecyclePhase } from '../contracts/state.js';

/** 笔记镜像的统计与状态类型（从 note-sync.ts 抽出，避免循环依赖）。 */

export interface NotePushStats {
  notes: number;
  written: number;
  skipped: number;
  records: number;
  orphans: number;
  skippedOrphans: number;
}

export interface NotePullStats {
  notes: number;
  applied: number;
  kept: number;
  conflicts: string[];
  protectedKeys: string[];
}

/**
 * 笔记镜像的运行状态（v1.7.0 起并入 canonical 相位）。
 *
 * 镜像没有“完成/失败”的终态：推送是持续的增量过程，空闲即 idle。
 */
export interface NoteSyncStatus {
  phase: LifecyclePhase;
  /** 有被合并的推送请求，当前这轮结束后会补跑一次。 */
  pendingRerun: boolean;
  /** 待推送的脏记录数。 */
  dirty: number;
}
