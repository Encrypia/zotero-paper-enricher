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
  /** 二选一确认；用户在无法弹框或直接关窗时返回 false（默认拒绝）。 */
  confirm(parent: RuntimeMainWindow | null, title: string, message: string): boolean;
  /**
   * 带勾选框的确认。
   *
   * `checked` 表示用户勾了"以后自动同意"；弹不出框时按"未确认、未勾选"处理。
   */
  confirmWithCheckbox(
    parent: RuntimeMainWindow | null,
    title: string,
    message: string,
    checkLabel: string,
    checkDefault: boolean,
  ): { confirmed: boolean; checked: boolean };
}

/** nsIPromptService 的按钮标志（与 XPCOM 常量一致）。 */
const BUTTON_POS_0 = 1;
const BUTTON_POS_1 = 256;
/** 用自定义字符串作为按钮标题。 */
const BUTTON_TITLE_IS_STRING = 127;

/**
 * 两个按钮都用自定义标题：`BUTTON_TITLE_IS_STRING * BUTTON_POS_0 + ... * BUTTON_POS_1`。
 *
 * 之前传 `flags=0`，Gecko 就退回默认的 OK/Cancel 并忽略我们给的标题，
 * 用户看到的就是"没有文案、只有 ok cancel"的空框。
 */
const TWO_STRING_BUTTONS = BUTTON_TITLE_IS_STRING * BUTTON_POS_0 + BUTTON_TITLE_IS_STRING * BUTTON_POS_1;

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
  confirmEx(
    parent: unknown,
    title: string,
    text: string,
    flags: number,
    title0: string | null,
    title1: string | null,
    title2: string | null,
    checkMessage: string | null,
    checkState: { value: boolean } | null,
  ): number;
}

interface ServicesLike {
  prompt?: NsIPromptServiceLike;
  wm?: { getMostRecentWindow(type: string): unknown };
}

function getServices(): ServicesLike | null {
  const candidate = (globalThis as { Services?: ServicesLike }).Services;
  return candidate ?? null;
}

/**
 * 父窗口。
 *
 * 优先用 Zotero 主窗口：`parent = null` 时某些 Gecko 构建会把弹框放在一个
 * 没有内容的宿主窗口里，表现为"空白弹框"。
 */
function resolveParent(explicit: RuntimeMainWindow | null): unknown {
  if (explicit) return explicit;
  const zotero = (globalThis as { Zotero?: { getMainWindow?(): unknown } }).Zotero;
  try {
    const main = zotero?.getMainWindow?.();
    if (main) return main;
  } catch {
    // 取不到就退回最近窗口。
  }
  try {
    const services = getServices();
    return services?.wm?.getMostRecentWindow('navigator:browser') ?? null;
  } catch {
    return null;
  }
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
      prompt.alert(resolveParent(parent), title, message);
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
      const result = prompt.prompt(resolveParent(parent), title, message, initialValue, null, null);
      return result ? result.value : null;
    },
    confirm(parent, title, message) {
      const services = getServices();
      const prompt = services?.prompt;
      if (!prompt?.confirmEx) {
        (globalThis as { Zotero?: { logError?(value: unknown): void } }).Zotero?.logError?.(
          `[paper-enricher] ${title}: ${message}（无法弹出确认框）`,
        );
        // 弹不出确认框时按"未同意"处理：自助配对不能被静默放行。
        return false;
      }
      const button = prompt.confirmEx(
        resolveParent(parent),
        title,
        message,
        TWO_STRING_BUTTONS,
        '允许',
        '拒绝',
        null,
        null,
        null,
      );
      return button === 0;
    },
    confirmWithCheckbox(parent, title, message, checkLabel, checkDefault) {
      const services = getServices();
      const prompt = services?.prompt;
      if (!prompt?.confirmEx) {
        (globalThis as { Zotero?: { logError?(value: unknown): void } }).Zotero?.logError?.(
          `[paper-enricher] ${title}: ${message}（无法弹出确认框）`,
        );
        return { confirmed: false, checked: false };
      }
      // nsIPromptService 用可变对象回写勾选状态，这是它唯一的返回通道。
      const checkState = { value: checkDefault };
      const button = prompt.confirmEx(
        resolveParent(parent),
        title,
        message,
        TWO_STRING_BUTTONS,
        '允许',
        '拒绝',
        null,
        checkLabel,
        checkState,
      );
      return { confirmed: button === 0, checked: checkState.value === true };
    },
  };
}
