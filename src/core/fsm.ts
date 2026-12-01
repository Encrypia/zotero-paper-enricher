/**
 * 极简显式状态机：转移表是数据，不是 if 链。
 *
 * 设计目标（见 docs/implicit-state-machines-review.md 第 6.2 节）：
 * - **可枚举**：`definition.transitions` 就是完整转移表，测试、文档、AI 都能直接读；
 * - **可校验**：`strict` 下非法转移抛错，生产下记录并保持原状态，绝不静默跑偏；
 * - **可观测**：每次转移发 `state:transition` 事件，并回调 `onTransition`；
 * - **可落盘**：`snapshot()` 产出可序列化的 `MachineSnapshot`。
 *
 * 不引入第三方状态机库：本项目需要的是转移表与断言，不是层级状态图。
 */

import type { JobLogger } from '../contracts/logging.js';
import { createMachineSnapshot, type MachineSnapshot, type StopReason } from '../contracts/state.js';
import type { AppEvents, EventBus } from './events.js';

/** 非法转移。`allowed` 是当前状态下可用的事件，便于定位应该改哪一层。 */
export class IllegalTransitionError extends Error {
  readonly machine: string;
  readonly from: string;
  readonly event: string;
  readonly allowed: readonly string[];

  constructor(machine: string, from: string, event: string, allowed: readonly string[]) {
    const hint = allowed.length ? `允许的事件：${allowed.join('、')}` : '该状态不接受任何事件';
    super(`状态机 ${machine} 在 ${from} 状态不接受事件 ${event}；${hint}`);
    this.name = 'IllegalTransitionError';
    this.machine = machine;
    this.from = from;
    this.event = event;
    this.allowed = allowed;
  }
}

/**
 * 状态机定义。
 *
 * `transitions` 只需列出**有出边**的状态；未列出的状态视为终态。
 * 目标状态必须在 `states` 中，构造时校验。
 */
export interface MachineDefinition<S extends string, E extends string> {
  readonly id: string;
  readonly states: readonly S[];
  readonly initial: S;
  readonly transitions: Readonly<Partial<Record<S, Partial<Record<E, S>>>>>;
  /** 显式声明终态，供测试断言“终态无出边”。 */
  readonly terminal?: readonly S[];
}

export interface TransitionInfo<S extends string, E extends string> {
  machine: string;
  from: S;
  to: S;
  event: E;
  at: string;
}

export interface MachineOptions<S extends string, E extends string> {
  /**
   * true：非法转移抛错（测试与开发环境）；
   * false：记录日志、回调后保持原状态（生产默认，避免界面因一次越界事件崩溃）。
   */
  readonly strict?: boolean;
  readonly now?: () => string;
  readonly logger?: JobLogger;
  readonly events?: EventBus<AppEvents>;
  readonly onTransition?: (info: TransitionInfo<S, E>) => void;
  readonly onIllegalTransition?: (error: IllegalTransitionError) => void;
}

export interface StateMachine<S extends string, E extends string> {
  readonly id: string;
  readonly states: readonly S[];
  state(): S;
  can(event: E): boolean;
  /** 当前状态允许的事件；用于错误信息、调试面板与测试。 */
  allowed(): E[];
  /** 执行一次转移；非法转移在 strict 下抛错，否则原样返回当前状态。 */
  dispatch(event: E): S;
  /** 生成可落盘快照；`reason` 用于表达“为什么停在这里”。 */
  snapshot(reason?: StopReason | null, at?: string): MachineSnapshot<S>;
  /** 回到初始状态；用于测试和一次性流程复用。 */
  reset(): S;
}

function asEdgeTable<S extends string, E extends string>(
  definition: MachineDefinition<S, E>,
): Record<string, Record<string, string> | undefined> {
  return definition.transitions as unknown as Record<string, Record<string, string> | undefined>;
}

/** 构造时校验定义；错误信息直接说明哪个状态/事件有问题。 */
export function validateMachineDefinition<S extends string, E extends string>(
  definition: MachineDefinition<S, E>,
): void {
  if (!definition.id.trim()) throw new Error('状态机 id 不能为空');
  const states = new Set<string>(definition.states);
  if (states.size === 0) throw new Error(`状态机 ${definition.id} 未声明任何状态`);
  if (!states.has(definition.initial)) {
    throw new Error(`状态机 ${definition.id} 的初始状态 ${definition.initial} 不在 states 中`);
  }
  for (const terminal of definition.terminal ?? []) {
    if (!states.has(terminal)) throw new Error(`状态机 ${definition.id} 的终态 ${terminal} 不在 states 中`);
  }
  for (const [from, edges] of Object.entries(asEdgeTable(definition))) {
    if (!states.has(from)) throw new Error(`状态机 ${definition.id} 的转移起点 ${from} 不在 states 中`);
    for (const [event, to] of Object.entries(edges ?? {})) {
      if (!states.has(to)) {
        throw new Error(`状态机 ${definition.id} 的转移 ${from} --${event}--> ${to} 目标状态不在 states 中`);
      }
    }
  }
}

export function createStateMachine<S extends string, E extends string>(
  definition: MachineDefinition<S, E>,
  options: MachineOptions<S, E> = {},
): StateMachine<S, E> {
  validateMachineDefinition(definition);
  const strict = options.strict ?? false;
  const now = options.now ?? (() => new Date().toISOString());
  const edges = asEdgeTable(definition);
  let current: S = definition.initial;

  const allowed = (): E[] => Object.keys(edges[current] ?? {}) as E[];

  return {
    id: definition.id,
    states: definition.states,
    state: () => current,
    can: (event) => edges[current]?.[event] !== undefined,
    allowed,
    dispatch(event) {
      const to = edges[current]?.[event] as S | undefined;
      if (to === undefined) {
        const error = new IllegalTransitionError(definition.id, current, event, allowed());
        if (strict) throw error;
        options.logger?.warn('非法状态转移已忽略', {
          machine: definition.id,
          from: current,
          event,
          allowed: error.allowed,
        });
        options.onIllegalTransition?.(error);
        return current;
      }
      const from = current;
      current = to;
      const at = now();
      options.events?.emit('state:transition', { machine: definition.id, from, to, event, at });
      options.onTransition?.({ machine: definition.id, from, to, event, at });
      return current;
    },
    snapshot(reason: StopReason | null = null, at?: string) {
      return createMachineSnapshot(definition.id, current, reason, at ?? now());
    },
    reset() {
      current = definition.initial;
      return current;
    },
  };
}

function escapeMermaid(text: string): string {
  return text.replace(/[^\w-]/g, '_');
}

/**
 * 由转移表生成 Mermaid 状态图。
 *
 * 用它可以自动生成 docs/state-machines.md，避免“文档说的和代码走的不是一回事”。
 */
export function toMermaid<S extends string, E extends string>(
  definition: MachineDefinition<S, E>,
  options: { title?: string } = {},
): string {
  validateMachineDefinition(definition);
  const edges = asEdgeTable(definition);
  const terminal = new Set<string>(definition.terminal ?? []);
  const lines: string[] = ['stateDiagram-v2'];
  if (options.title) lines.push(`  %% ${options.title}`);
  lines.push(`  [*] --> ${escapeMermaid(definition.initial)}`);
  for (const state of definition.states) {
    const outgoing = Object.entries(edges[state] ?? {});
    if (outgoing.length === 0 && terminal.has(state)) {
      lines.push(`  ${escapeMermaid(state)} --> [*]`);
    }
    for (const [event, to] of outgoing) {
      lines.push(`  ${escapeMermaid(state)} --> ${escapeMermaid(to)}: ${escapeMermaid(event)}`);
    }
  }
  return lines.join('\n');
}
