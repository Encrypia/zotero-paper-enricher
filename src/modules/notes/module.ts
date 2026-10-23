import type { MutableServiceContainer } from '../../core/container.js';
import type { ModuleDefinition } from '../../core/module.js';
import { createNotesService, type NotesServiceMethods } from './service.js';
import { NOTES_MODULE_ID, type NotesServiceOptions } from './types.js';

export interface NotesModuleDeps extends NotesServiceOptions {
  /** 12 传入可写容器时，模块启动即注册 notes 服务。 */
  container?: MutableServiceContainer;
}

/**
 * 08 模块定义：提供 notes 服务。
 *
 * ai 与 storage 是必需依赖（只通过契约接口注入，不导入兄弟模块实现）；
 * extra 通道缺失时 remark 写入降级为 denied，模块本身仍可启动。
 */
export function createNotesModule(deps: NotesModuleDeps): ModuleDefinition {
  const service: NotesServiceMethods = createNotesService(deps);
  return {
    id: NOTES_MODULE_ID,
    requires: ['ai', 'storage'],
    provides: ['notes'],
    start() {
      const container = deps.container;
      if (!container) return;
      if (!container.has('notes')) container.register('notes', service);
    },
    stop() {
      // 无后台资源；预览缓存随服务实例回收。
    },
  };
}
