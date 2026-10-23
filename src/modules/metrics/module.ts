import type { MutableServiceContainer } from '../../core/container.js';
import type { ModuleContext, ModuleDefinition } from '../../core/module.js';
import type { MetricsService } from '../../contracts/services.js';

/**
 * 模块注册定义，供 12 在集成阶段使用。
 *
 * 服务实例由调用方构造（本地表路径、来源清单、Top 列表都来自设置），
 * 本模块不自行读取 prefs，也不持有路径之外的秘密。
 */
export interface MetricsModuleOptions {
  createService(context: ModuleContext): MetricsService | Promise<MetricsService>;
  moduleId?: string;
}

export const METRICS_MODULE_ID = 'metrics';

export function createMetricsModule(options: MetricsModuleOptions): ModuleDefinition {
  return {
    id: options.moduleId ?? METRICS_MODULE_ID,
    requires: [],
    provides: ['metrics'],
    async start(context: ModuleContext): Promise<void> {
      const container = context.services as MutableServiceContainer;
      const service = await options.createService(context);
      container.register('metrics', service);
      context.logger.info('metrics 服务已注册', { module: METRICS_MODULE_ID });
    },
    stop(context: ModuleContext): void {
      context.logger.debug('metrics 模块停止；容器不提供注销接口', { module: METRICS_MODULE_ID });
    },
  };
}
