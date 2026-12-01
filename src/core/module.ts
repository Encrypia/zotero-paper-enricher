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
  /** 当前处于 started 的模块（不是历史累计）。 */
  started: string[];
  /** 当前处于 stopped 的模块；重启插件是新建注册表，不会与历史混淆。 */
  stopped: string[];
}

/**
 * 单个模块的相位。
 *
 * 过去注册表只维护 `started`/`stopped` 两个数组，无法回答“模块 X 现在到底在不在运行”。
 * 现在每个模块有一个显式状态机（core/fsm.ts），数组只是从相位派生出来的视图。
 */
export type ModulePhase = 'registered' | 'starting' | 'started' | 'stopping' | 'stopped' | 'failed';

export type ModuleEvent = 'start' | 'started' | 'stop' | 'stopped' | 'failed';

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
