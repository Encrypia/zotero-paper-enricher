import { createSettingsController, createMemoryPreferenceStore } from '../../ui/settings-state.js';
import { mountSettingsWindow } from '../../ui/dom/settings-window.js';
import { currentDocument } from '../../ui/dom/dom-types.js';
import type { ServiceMap } from '../../contracts/services.js';
import type { UiPreferenceStore } from '../../ui/settings-state.js';

/**
 * 首选项面板脚本。
 *
 * 面板以 XHTML 片段形式加载，拿不到 `openDialog` 的 arguments，
 * 所以服务从主窗口的 `PaperEnricherApp` 取（由 composition 在窗口加载时挂上）。
 */

interface PaneApp {
  services: ServiceMap;
  preferenceStore: UiPreferenceStore;
}

function resolveApp(): PaneApp | null {
  const zotero = (globalThis as {
    Zotero?: { getMainWindow?(): { PaperEnricherApp?: PaneApp } | null };
    ZoteroPane?: unknown;
  }).Zotero;
  const main = zotero?.getMainWindow?.() ?? null;
  return main?.PaperEnricherApp ?? null;
}

const doc = currentDocument();
const status = doc?.getElementById('config-status') ?? null;
const app = resolveApp();

if (!app?.services) {
  if (status) {
    status.textContent = '插件尚未就绪：请等 Zotero 主窗口加载完成后再打开本页，或重新启用插件。';
  }
} else {
  const controller = createSettingsController({
    settings: app.services.settings,
    preferences: app.preferenceStore ?? createMemoryPreferenceStore(),
    ai: app.services.ai,
  });
  if (doc) mountSettingsWindow({ controller, doc });
  void controller.load();
}
