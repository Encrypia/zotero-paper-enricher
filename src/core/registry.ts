import type { ServiceName } from '../contracts/services.js';
import { createStateMachine, type MachineDefinition, type StateMachine } from './fsm.js';
import {
  ModuleLifecycleError,
  ModuleRegistrationError,
  type LifecycleState,
  type ModuleContext,
  type ModuleDefinition,
  type ModuleEvent,
  type ModulePhase,
} from './module.js';

export interface ModuleRegistry {
  register(module: ModuleDefinition): void;
  /** 按依赖顺序返回模块 id；存在循环依赖时抛错。 */
  order(): string[];
  /** 按依赖顺序启动；失败时回滚已启动的模块。重复调用只启动尚未启动的模块。 */
  startAll(context: ModuleContext): Promise<void>;
  /** 逆序停止全部已启动模块。 */
  stopAll(context: ModuleContext): Promise<void>;
  state(): LifecycleState;
  /** 单个模块当前相位；未注册返回 null。 */
  phase(id: string): ModulePhase | null;
  get(id: string): ModuleDefinition | undefined;
}

/**
 * 模块生命周期转移表。
 *
 * - `stopped -> starting` 允许：同一注册表可以再次启动（插件手工 reload 的兜底）；
 * - `failed -> starting` 允许：启动失败后可以重试；
 * - 其余越界转移在注册表内部被守卫拦住，不会走到状态机。
 */
export const MODULE_MACHINE: MachineDefinition<ModulePhase, ModuleEvent> = {
  id: 'module-lifecycle',
  states: ['registered', 'starting', 'started', 'stopping', 'stopped', 'failed'],
  initial: 'registered',
  transitions: {
    registered: { start: 'starting' },
    starting: { started: 'started', failed: 'failed' },
    started: { stop: 'stopping' },
    stopping: { stopped: 'stopped', failed: 'failed' },
    stopped: { start: 'starting' },
    failed: { start: 'starting' },
  },
};

/**
 * 由 provides/requires 推导启动顺序。
 * A 提供 service，B 需要该 service，则 A 必须先于 B。
 */
function computeOrder(modules: readonly ModuleDefinition[]): string[] {
  const byId = new Map(modules.map((module) => [module.id, module]));
  const providerOf = new Map<ServiceName, string>();
  for (const module of modules) {
    for (const service of module.provides ?? []) {
      const existing = providerOf.get(service);
      if (existing && existing !== module.id) {
        throw new ModuleRegistrationError(`服务 ${service} 被 ${existing} 与 ${module.id} 同时提供`);
      }
      providerOf.set(service, module.id);
    }
  }

  const edges = new Map<string, Set<string>>();
  for (const module of modules) edges.set(module.id, new Set());
  for (const module of modules) {
    for (const service of module.requires) {
      const provider = providerOf.get(service);
      if (provider && provider !== module.id) {
        edges.get(provider)?.add(module.id);
      }
    }
  }

  const indegree = new Map<string, number>();
  for (const module of modules) indegree.set(module.id, 0);
  for (const targets of edges.values()) {
    for (const target of targets) indegree.set(target, (indegree.get(target) ?? 0) + 1);
  }

  const queue = modules.map((module) => module.id).filter((id) => (indegree.get(id) ?? 0) === 0);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift() as string;
    order.push(id);
    for (const target of edges.get(id) ?? []) {
      const next = (indegree.get(target) ?? 0) - 1;
      indegree.set(target, next);
      if (next === 0) queue.push(target);
    }
  }

  if (order.length !== modules.length) {
    const cyclic = modules.map((module) => module.id).filter((id) => !order.includes(id));
    throw new ModuleLifecycleError(`模块存在循环依赖: ${cyclic.join(' -> ')}`);
  }
  for (const id of order) if (!byId.has(id)) throw new ModuleLifecycleError(`未知模块: ${id}`);
  return order;
}

export function createModuleRegistry(): ModuleRegistry {
  const modules = new Map<string, ModuleDefinition>();
  const machines = new Map<string, StateMachine<ModulePhase, ModuleEvent>>();
  /** 当前正在运行的模块，按启动顺序保存；停止时逆序使用。 */
  const startedOrder: string[] = [];

  const registry: ModuleRegistry = {
    register(module) {
      if (!module.id.trim()) throw new ModuleRegistrationError('模块 id 不能为空');
      if (modules.has(module.id)) throw new ModuleRegistrationError(`模块已注册: ${module.id}`);
      modules.set(module.id, { ...module, requires: [...module.requires], provides: [...(module.provides ?? [])] });
      // strict：注册表内部的转移都是受控的，越界即代码错误，应当尽早暴露。
      machines.set(module.id, createStateMachine(MODULE_MACHINE, { strict: true }));
    },
    order() {
      return computeOrder([...modules.values()]);
    },
    async startAll(context) {
      const order = registry.order();
      for (const id of order) {
        const module = modules.get(id) as ModuleDefinition;
        const missing = module.requires.filter((service) => !context.services.has(service));
        if (missing.length) {
          throw new ModuleLifecycleError(`模块 ${id} 缺少依赖服务: ${missing.join(', ')}`);
        }
      }
      for (const id of order) {
        const module = modules.get(id) as ModuleDefinition;
        const machine = machines.get(id) as StateMachine<ModulePhase, ModuleEvent>;
        // 已在运行的不重复启动；重复调用 startAll 只补齐尚未启动的模块。
        if (machine.state() === 'started') continue;
        if (!machine.can('start')) {
          throw new ModuleLifecycleError(`模块 ${id} 当前相位 ${machine.state()} 不能启动`);
        }
        machine.dispatch('start');
        try {
          await module.start(context);
        } catch (error) {
          machine.dispatch('failed');
          await registry.stopAll(context);
          throw new ModuleLifecycleError(
            `模块 ${id} 启动失败: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        machine.dispatch('started');
        startedOrder.push(id);
      }
    },
    async stopAll(context) {
      const ids = [...startedOrder].reverse();
      try {
        for (const id of ids) {
          const module = modules.get(id);
          const machine = machines.get(id);
          if (!module || !machine) continue;
          if (machine.can('stop')) machine.dispatch('stop');
          try {
            await module.stop(context);
          } finally {
            if (machine.can('stopped')) machine.dispatch('stopped');
          }
        }
      } finally {
        startedOrder.length = 0;
      }
    },
    state() {
      const registered = [...modules.keys()];
      return {
        registered,
        // started/stopped 都是**当前**相位的视图，不再混入历史。
        started: registered.filter((id) => machines.get(id)?.state() === 'started'),
        stopped: registered.filter((id) => machines.get(id)?.state() === 'stopped'),
      };
    },
    phase(id) {
      return machines.get(id)?.state() ?? null;
    },
    get(id) {
      return modules.get(id);
    },
  };
  return registry;
}
