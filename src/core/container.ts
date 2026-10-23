import { SERVICE_NAMES, type ServiceContainer, type ServiceMap, type ServiceName } from '../contracts/services.js';

/**
 * 极简 DI 容器。
 *
 * 约束：
 * - 只接受 contracts 中声明的服务名，未知名称直接报错，避免模块自造服务；
 * - 注册只允许一次，防止后注册者悄悄覆盖别人的实现；
 * - freeze 之后禁止再注册，用于检查集成阶段是否越界修改。
 */
export interface MutableServiceContainer extends ServiceContainer {
  register<K extends ServiceName>(name: K, implementation: ServiceMap[K]): void;
  freeze(): void;
  readonly frozen: boolean;
  names(): ServiceName[];
  missing(): ServiceName[];
}

export class ServiceRegistrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceRegistrationError';
  }
}

function assertServiceName(name: string): asserts name is ServiceName {
  if (!(SERVICE_NAMES as readonly string[]).includes(name)) {
    throw new ServiceRegistrationError(`未知服务名: ${name}；请先由基础任务在 contracts 中声明`);
  }
}

export function createServiceContainer(): MutableServiceContainer {
  const registry = new Map<ServiceName, unknown>();
  let frozen = false;

  return {
    get<K extends ServiceName>(name: K): ServiceMap[K] {
      assertServiceName(name);
      const implementation = registry.get(name);
      if (implementation === undefined) throw new ServiceRegistrationError(`服务未注册: ${name}`);
      return implementation as ServiceMap[K];
    },
    has(name) {
      return registry.has(name);
    },
    register(name, implementation) {
      assertServiceName(name);
      if (frozen) throw new ServiceRegistrationError(`容器已冻结，不能再注册: ${name}`);
      if (registry.has(name)) throw new ServiceRegistrationError(`服务已注册: ${name}`);
      if (implementation === null || implementation === undefined) {
        throw new ServiceRegistrationError(`服务实现不能为空: ${name}`);
      }
      registry.set(name, implementation);
    },
    freeze() {
      frozen = true;
    },
    get frozen() {
      return frozen;
    },
    names() {
      return [...registry.keys()];
    },
    missing() {
      return SERVICE_NAMES.filter((name) => !registry.has(name));
    },
  };
}
