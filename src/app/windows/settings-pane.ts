import { createSettingsController, createMemoryPreferenceStore } from '../../ui/settings-state.js';
import { mountSettingsWindow } from '../../ui/dom/settings-window.js';
import { currentDocument, type DomDocument, type DomElement } from '../../ui/dom/dom-types.js';
import type { ServiceMap } from '../../contracts/services.js';
import type { UiPreferenceStore } from '../../ui/settings-state.js';

/**
 * 首选项面板脚本。
 *
 * 两个必须处理的坑：
 * 1. 面板以 XHTML **片段**方式加载，注入的脚本可能先于片段插入 DOM：此时
 *    `getElementById` 全为 null，直接挂载会抛错，界面永远停在"正在加载设置…"。
 *    所以先等容器出现，再挂载。
 * 2. 片段拿不到 `openDialog` 的 arguments，服务从主窗口的 `PaperEnricherApp` 取。
 */

interface PaneApp {
  services: ServiceMap;
  preferenceStore: UiPreferenceStore;
}

const MOUNT_FLAG = '__paperEnricherPaneMounted';

function resolveApp(): PaneApp | null {
  const zotero = (globalThis as { Zotero?: { getMainWindow?(): { PaperEnricherApp?: PaneApp } | null } }).Zotero;
  return zotero?.getMainWindow?.()?.PaperEnricherApp ?? null;
}

function setStatus(doc: DomDocument | null, text: string): void {
  const node = doc?.getElementById('config-status');
  if (node) node.textContent = text;
}

/** 轮询等待片段插入完成。 */
function waitForElement(doc: DomDocument | null, id: string, timeoutMs = 5000): Promise<DomElement | null> {
  return new Promise((resolve) => {
    if (!doc) {
      resolve(null);
      return;
    }
    const started = Date.now();
    const tick = (): void => {
      const found = doc.getElementById(id);
      if (found) {
        resolve(found);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        resolve(null);
        return;
      }
      setTimeout(tick, 100);
    };
    tick();
  });
}

async function main(): Promise<void> {
  const doc = currentDocument();
  if (!doc) return;

  const container = await waitForElement(doc, 'sections');
  if (!container) {
    setStatus(doc, '界面未加载：找不到设置容器。请关闭设置窗口后重试；若持续出现，请重新安装插件。');
    return;
  }

  const withFlag = doc as unknown as Record<string, unknown>;
  if (withFlag[MOUNT_FLAG]) return;

  const app = resolveApp();
  if (!app?.services) {
    setStatus(doc, '插件尚未就绪：请等 Zotero 主窗口加载完成后再打开本页，或重新启用插件。');
    return;
  }

  try {
    withFlag[MOUNT_FLAG] = true;
    const controller = createSettingsController({
      settings: app.services.settings,
      preferences: app.preferenceStore ?? createMemoryPreferenceStore(),
      ai: app.services.ai,
    });
    mountSettingsWindow({ controller, doc });
    await controller.load();
  } catch (error) {
    withFlag[MOUNT_FLAG] = false;
    const message = error instanceof Error ? error.message : String(error);
    setStatus(doc, `设置加载失败：${message}`);
    (globalThis as { Zotero?: { logError?(value: unknown): void } }).Zotero?.logError?.(error);
  }
}

void main();
