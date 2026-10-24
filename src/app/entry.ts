import { createPaperEnricherApp, type PaperEnricherApp } from './composition.js';
import { ensureAbortController } from './adapters/abort-polyfill.js';
import { isSupportedZoteroVersion, type RuntimeMainWindow, type RuntimeServices, type RuntimeZotero } from './runtime.js';

export interface AddonInfo {
  id: string;
  version: string;
  rootURI: string | null;
}

export interface StartupReport {
  addonId: string;
  addonVersion: string;
  modules: string[];
  services: number;
  zoteroVersionSupported: boolean;
}

let current: PaperEnricherApp | null = null;

/**
 * 插件启动入口。
 *
 * `bootstrap.js` 用 `Services.scriptloader.loadSubScript` 把打包后的单文件 IIFE
 * 载入共享 scope，再调用本函数。生命周期异常会向上抛，由 bootstrap 记录后
 * 交给 Zotero 的插件管理器处理（不会留下半初始化状态：模块启动失败时注册表已回滚）。
 */
export async function startup(
  info: AddonInfo,
  zotero: RuntimeZotero,
  services?: RuntimeServices,
): Promise<StartupReport> {
  // 必须在任何任务上下文创建之前：Zotero 的插件沙箱没有 AbortController。
  ensureAbortController();
  if (current) {
    // 重复启动（例如手工 reload）：先干净停掉旧实例。
    await shutdown();
  }
  await Promise.resolve(zotero.initializationPromise);
  const app = createPaperEnricherApp({ zotero, services, logLevel: 'info', pluginVersion: info.version, pluginID: info.id });
  await app.start();
  current = app;
  const state = app.state();
  const report: StartupReport = {
    addonId: info.id,
    addonVersion: info.version,
    modules: state.started,
    services: app.container.names().length,
    zoteroVersionSupported: isSupportedZoteroVersion(zotero.version ?? null),
  };
  zotero.debug?.(`[paper-enricher] 已启动 ${info.version}（模块 ${state.started.length} 个）`);
  registerPreferencePane(zotero, info);
  return report;
}

/**
 * 注册「设置 → 论文补全」面板。
 *
 * Zotero 以 XHTML 片段方式加载（默认 XUL 命名空间），脚本通过 scripts 注入；
 * 面板也随之在插件停用时自动注销，无需手动清理。
 */
function registerPreferencePane(zotero: RuntimeZotero, info: AddonInfo): void {
  const panes = zotero.PreferencePanes;
  if (!panes?.register) {
    zotero.debug?.('[paper-enricher] 当前 Zotero 无 PreferencePanes API，跳过首选项面板');
    return;
  }
  const base = info.rootURI ?? 'chrome://paper-enricher/';
  void panes
    .register({
      pluginID: info.id,
      id: 'paper-enricher-pane',
      label: '论文补全',
      src: `${base}content/settings-pane.xhtml`,
      scripts: [`${base}content/settings-pane.js`],
      // 设置侧栏里的图标（与右键菜单、列菜单同一个图）。
      image: `${base}content/icons/pe-32.png`,
    })
    .then((id) => zotero.debug?.(`[paper-enricher] 首选项面板已注册: ${id}`))
    .catch((error: unknown) => {
      zotero.logError?.(error);
      zotero.debug?.(`[paper-enricher] 首选项面板注册失败: ${String(error)}`);
    });
}

export async function shutdown(): Promise<void> {
  const app = current;
  current = null;
  if (!app) return;
  try {
    await app.stop();
  } finally {
    app.logger.info('插件已停用');
  }
}

export function onMainWindowLoad(window: RuntimeMainWindow): void {
  current?.onMainWindowLoad(window);
}

export function onMainWindowUnload(window: RuntimeMainWindow): void {
  current?.onMainWindowUnload(window);
}

/** 排障用：返回当前应用实例（未启动为 null）。 */
export function app(): PaperEnricherApp | null {
  return current;
}

export { createPaperEnricherApp };
export type { PaperEnricherApp };
