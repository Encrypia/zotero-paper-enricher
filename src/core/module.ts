import type { JobLogger } from '../contracts/logging.js';
import type { ServiceContainer, ServiceName } from '../contracts/services.js';

/**
 * 模块描述。
 *
 * 约束：
 * - 依赖只能声明为 contracts 中的服务名，禁止导入兄弟模块实现文件；
 * - provides 声明本模块注册的服务，供生命周期排序与循环依赖检查；
 * - start 失败时注册表会回滚已启动的模块，避免半初始化状态。
 */
export interface ModuleContext {
  services: ServiceContainer;
  logger: JobLogger;
}

export interface ModuleDefinition {
  /** 唯一模块标识，例如 'abstract'、'ui'。 */
  id: string;
  /** 启动前必须已在容器中注册的服务。 */
  requires: ServiceName[];
  /** 本模块启动时注册的服务。 */
  provides?: ServiceName[];
  start(context: ModuleContext): void | Promise<void>;
  stop(context: ModuleContext): void | Promise<void>;
}

export interface LifecycleState {
  registered: string[];
  started: string[];
  stopped: string[];
}

export class ModuleRegistrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModuleRegistrationError';
  }
}

export class ModuleLifecycleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModuleLifecycleError';
  }
}
