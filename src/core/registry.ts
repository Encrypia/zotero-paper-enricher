import type { ServiceName } from '../contracts/services.js';
import {
  ModuleLifecycleError,
  ModuleRegistrationError,
  type LifecycleState,
  type ModuleContext,
  type ModuleDefinition,
} from './module.js';

export interface ModuleRegistry {
  register(module: ModuleDefinition): void;
  /** 按依赖顺序返回模块 id；存在循环依赖时抛错。 */
  order(): string[];
  /** 按依赖顺序启动；失败时回滚已启动的模块。 */
  startAll(context: ModuleContext): Promise<void>;
  /** 逆序停止全部已启动模块。 */
  stopAll(context: ModuleContext): Promise<void>;
  state(): LifecycleState;
  get(id: string): ModuleDefinition | undefined;
}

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
  const started: string[] = [];
  const stopped: string[] = [];

  const registry: ModuleRegistry = {
    register(module) {
      if (!module.id.trim()) throw new ModuleRegistrationError('模块 id 不能为空');
      if (modules.has(module.id)) throw new ModuleRegistrationError(`模块已注册: ${module.id}`);
      modules.set(module.id, { ...module, requires: [...module.requires], provides: [...(module.provides ?? [])] });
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
        try {
          await module.start(context);
        } catch (error) {
          await registry.stopAll(context);
          throw new ModuleLifecycleError(
            `模块 ${id} 启动失败: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        started.push(id);
      }
    },
    async stopAll(context) {
      for (const id of [...started].reverse()) {
        const module = modules.get(id);
        if (!module) continue;
        try {
          await module.stop(context);
        } finally {
          if (!stopped.includes(id)) stopped.push(id);
        }
      }
      started.length = 0;
    },
    state() {
      return {
        registered: [...modules.keys()],
        started: [...started],
        stopped: [...stopped],
      };
    },
    get(id) {
      return modules.get(id);
    },
  };
  return registry;
}
