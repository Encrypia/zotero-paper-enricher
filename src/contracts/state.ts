/**
 * 共享状态词汇：流程相位、停止原因、状态机快照与结果聚合。
 *
 * 本文件解决两类长期问题（见 docs/implicit-state-machines-review.md）：
 *
 * 1. 同一语义在不同层换名字：任务、同步、补全、生成各自发明“完成/失败/取消”。
 *    这里只定义**跨模块共用**的部分；模块内部的展示细节仍留在模块里。
 * 2. 同一判断被实现多次：多结果聚合（combine / jobStatusFor / summarize）
 *    统一走 `deriveOutcome()` 与 `summarizeOutcomes()`。
 *
 * 约定：
 * - 状态名与原因一律是枚举字面量，禁止用自由文案代替；
 * - 新增原因必须同时决定它是否可续跑（`canResumeFrom`），UI 不再各自判断；
 * - 本文件不依赖任何模块实现，只依赖 contracts。
 */

import { isTerminalStatus, type OutcomeStatus } from './status.js';

/**
 * 流程相位（生命周期轴，v1.7.0）。
 *
 * 与 `OutcomeStatus`（结果轴）正交：一次长流程在任一时刻有一个相位，
 * 结束时再记一个结果。云同步、机构下载等长期流程统一用这套词表；
 * 模块自己的历史取值（如云同步的 `kind`）保留为**派生别名**，不再各造一套。
 */
export const LIFECYCLE_PHASES = [
  /** 未开始，或已作废。 */
  'idle',
  /** 正在执行。 */
  'running',
  /** 正在暂停（等待请求结束）。 */
  'pausing',
  /** 已暂停，可能可继续。 */
  'paused',
  /** 正在停止（等待请求结束）。 */
  'stopping',
  /** 已停止（终态）。 */
  'stopped',
  /** 正常完成（终态）。 */
  'done',
] as const;

export type LifecyclePhase = (typeof LIFECYCLE_PHASES)[number];

/** 有任务在进行中（含暂停/停止的过渡态）。 */
export function isActivePhase(phase: LifecyclePhase): boolean {
  return phase === 'running' || phase === 'pausing' || phase === 'paused' || phase === 'stopping';
}

/** 已结束且不会自行继续（是否可继续看 `canResumeFrom(reason)`）。 */
export function isTerminalPhase(phase: LifecyclePhase): boolean {
  return phase === 'stopped' || phase === 'done';
}

/** 结果轴 → 流程相位；用于把一次调用的结果映射到长流程的终止相位。 */
export function phaseForOutcome(status: OutcomeStatus): LifecyclePhase {
  if (status === 'not_requested') return 'idle';
  if (status === 'running') return 'running';
  if (status === 'failed' || status === 'cancelled') return 'stopped';
  return 'done';
}

/**
 * 停止或暂停的原因。
 *
 * 为什么必须是枚举：用户最需要区分的是“我能重试吗”。
 * 进程重启、用户取消、限流、权限拒绝四种场景的重试策略完全不同，
 * 过去它们被写成自由文案，只能靠关键字匹配或干脆都显示为失败。
 */
export const STOP_REASONS = [
  /** 用户主动停止。 */
  'user_cancelled',
  /** 进程重启导致中断；不等于用户取消，也不等于失败。 */
  'process_restart',
  /** 来源限流：稍后可继续。 */
  'rate_limited',
  /** 缺少权限或凭据：需要用户处理后才能继续。 */
  'access_denied',
  /** 没有可处理的内容（例如所选条目都已补齐）：不是失败。 */
  'no_material',
  /** 等待用户确认（例如 AI 材料预览已就绪、尚未发送）。 */
  'awaiting_confirmation',
  /** 双端/来源冲突：需要用户选择。 */
  'conflict',
  /** 内部看门狗发现长时间无进展：可重试。 */
  'stalled',
  /** 网络异常：可重试。 */
  'network_error',
  /** 未归类原因；默认不可自动续跑。 */
  'unknown',
] as const;

export type StopReason = (typeof STOP_REASONS)[number];

/** 可以直接“继续”的原因：不需要用户先去改设置或凭据。 */
const RESUMABLE_REASONS: readonly StopReason[] = [
  'rate_limited',
  'access_denied',
  'stalled',
  'network_error',
  'conflict',
  'awaiting_confirmation',
];

/** 校验外部输入（配置、导入 JSON、持久化快照）里的原因。 */
export function isStopReason(value: unknown): value is StopReason {
  return typeof value === 'string' && (STOP_REASONS as readonly string[]).includes(value);
}

/**
 * 该原因下用户能否“继续”。
 *
 * 这是**唯一**判断入口：UI 不再按 phase 或文案各自推断，
 * 因此也不会出现“显示已暂停但没有继续按钮”或“失败后无法重试”。
 */
export function canResumeFrom(reason: StopReason | null): boolean {
  return reason !== null && RESUMABLE_REASONS.includes(reason);
}

/**
 * 状态机快照：机器名 + 当前状态 + 原因。
 *
 * 可直接序列化落盘（state 记录或 prefs），恢复时用 `state` 校验归属。
 * `machine` 让同一份存储能被多个状态机复用而不混淆。
 */
export interface MachineSnapshot<S extends string = string> {
  readonly machine: string;
  readonly state: S;
  readonly reason: StopReason | null;
  /** 由 `canResumeFrom` 推导，避免读方再算一次。 */
  readonly canResume: boolean;
  /** ISO 8601 时间。 */
  readonly at: string;
}

export function createMachineSnapshot<S extends string>(
  machine: string,
  state: S,
  reason: StopReason | null,
  at: string,
): MachineSnapshot<S> {
  return { machine, state, reason, canResume: canResumeFrom(reason), at };
}

/**
 * 长流程生命周期的快照（v1.7.0）。
 *
 * 在 `MachineSnapshot` 之上补一个“最近结果”，这样 UI/日志只需读一份对象：
 * 相位说明现在在做什么，结果与原因说明为什么停下、能不能继续。
 */
export interface LifecycleSnapshot extends MachineSnapshot<LifecyclePhase> {
  /** 最近一次结果；运行中或未开始为 null。 */
  readonly outcome: OutcomeStatus | null;
}

export function createLifecycleSnapshot(
  machine: string,
  phase: LifecyclePhase,
  outcome: OutcomeStatus | null,
  reason: StopReason | null,
  at: string,
): LifecycleSnapshot {
  return { ...createMachineSnapshot(machine, phase, reason, at), outcome };
}

/**
 * 多结果聚合的计数。
 *
 * 与 `JobProgress` 的区别：这里显式区分 cancelled 与 skipped，
 * 让调用方自己决定在只有 5 个计数字段的地方如何合并（见 agent/jobs.ts）。
 */
export interface OutcomeSummary {
  total: number;
  /** 已到终态的条数（含 succeeded/failed/cancelled/skipped）。 */
  completed: number;
  /** 尚未结束的条数（running 或 not_requested）。 */
  pending: number;
  /** success 与 partial：拿到了可用结果。 */
  succeeded: number;
  failed: number;
  cancelled: number;
  /** 终态但没有可用值：not_found。 */
  skipped: number;
  /** 由 `deriveOutcome` 给出的整体状态。 */
  status: OutcomeStatus;
}

/**
 * 把一组状态聚合为一个状态。
 *
 * 这是**唯一**实现，取代过去分散的 combine()、jobStatusFor() 的终态分支等。
 *
 * 优先级（从高到低）：
 *   failed（若同时有可用结果则降级为 partial）
 *   > partial > success > cancelled > not_found > running > not_requested
 *
 * 说明：`running` 优先级最低是有意为之——仍有条目在跑时，
 * 调用方应先用 `summarizeOutcomes().pending` 判断，而不是依赖聚合状态。
 */
export function deriveOutcome(statuses: readonly OutcomeStatus[]): OutcomeStatus {
  if (statuses.length === 0) return 'not_requested';
  if (statuses.includes('failed')) {
    return statuses.some((status) => status === 'success' || status === 'partial') ? 'partial' : 'failed';
  }
  if (statuses.includes('partial')) return 'partial';
  if (statuses.includes('success')) return 'success';
  if (statuses.includes('cancelled')) return 'cancelled';
  if (statuses.includes('not_found')) return 'not_found';
  if (statuses.includes('running')) return 'running';
  return 'not_requested';
}

/**
 * 统计一组状态，并给出整体状态。
 *
 * 计数定义固定：
 * - succeeded = success | partial
 * - skipped   = not_found（终态但无值）
 * - pending   = running | not_requested（未结束或未发起）
 */
export function summarizeOutcomes(statuses: readonly OutcomeStatus[]): OutcomeSummary {
  let succeeded = 0;
  let failed = 0;
  let cancelled = 0;
  let skipped = 0;
  let pending = 0;

  for (const status of statuses) {
    if (!isTerminalStatus(status)) {
      pending += 1;
      continue;
    }
    if (status === 'success' || status === 'partial') succeeded += 1;
    else if (status === 'failed') failed += 1;
    else if (status === 'cancelled') cancelled += 1;
    else skipped += 1;
  }

  return {
    total: statuses.length,
    completed: succeeded + failed + cancelled + skipped,
    pending,
    succeeded,
    failed,
    cancelled,
    skipped,
    status: deriveOutcome(statuses),
  };
}
