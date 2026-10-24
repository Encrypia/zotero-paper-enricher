import type { RuntimeMainWindow } from '../runtime.js';

/**
 * 对话框服务。
 *
 * 为什么不用 `window.alert` / `window.prompt`：Zotero 10（Gecko 140）的 chrome
 * 主窗口上没有这两个方法，`window.alert?.(...)` 会**静默无操作**——点菜单像没反应。
 * Zotero 自身代码统一用 `Services.prompt`（nsIPromptService），这里照做。
 */
export interface PromptService {
  /** 显示提示；parent 为 null 时用当前活动窗口。 */
  alert(parent: RuntimeMainWindow | null, title: string, message: string): void;
  /** 询问一行文本；用户取消返回 null。 */
  promptText(
    parent: RuntimeMainWindow | null,
    title: string,
    message: string,
    initialValue?: string,
  ): string | null;
}

interface NsIPromptServiceLike {
  alert(parent: unknown, title: string, text: string): void;
  prompt(
    parent: unknown,
    title: string,
    text: string,
    value: string,
    checkMessage: string | null,
    checkState: { value: boolean } | null,
  ): { value: string } | null;
}

interface ServicesLike {
  prompt?: NsIPromptServiceLike;
  wm?: { getMostRecentWindow(type: string): unknown };
}

/** 从全局取 `Services`；非 Zotero 环境返回 null。 */
function getServices(): ServicesLike | null {
  const candidate = (globalThis as { Services?: ServicesLike }).Services;
  return candidate ?? null;
}

/** 真实实现：走 nsIPromptService。 */
export function createGeckoPromptService(): PromptService {
  return {
    alert(parent, title, message) {
      const services = getServices();
      const prompt = services?.prompt;
      if (!prompt) {
        // 没有 Services.prompt 时不假装成功：把内容写进错误日志便于排查。
        (globalThis as { Zotero?: { logError?(value: unknown): void } }).Zotero?.logError?.(
          `[paper-enricher] ${title}: ${message}`,
        );
        return;
      }
      prompt.alert(parent ?? null, title, message);
    },
    promptText(parent, title, message, initialValue = '') {
      const services = getServices();
      const prompt = services?.prompt;
      if (!prompt) {
        (globalThis as { Zotero?: { logError?(value: unknown): void } }).Zotero?.logError?.(
          `[paper-enricher] ${title}: ${message}（无法弹出输入框）`,
        );
        return null;
      }
      const result = prompt.prompt(parent ?? null, title, message, initialValue, null, null);
      return result ? result.value : null;
    },
  };
}
