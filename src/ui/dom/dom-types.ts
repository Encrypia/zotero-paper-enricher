/**
 * 最小 DOM 类型声明。
 *
 * 项目 tsconfig 只引入 ES2023 lib（不含 DOM），而窗口脚本运行在 Zotero 的
 * XHTML 窗口中。这里声明界面实际用到的那一小部分结构，避免把 DOM 类型
 * 扩散到纯逻辑模块；本目录的文件不在 node:test 中执行。
 */
export interface DomEvent {
  preventDefault(): void;
  stopPropagation?(): void;
  key?: string;
  target?: unknown;
}

export interface DomClassList {
  add(...names: string[]): void;
  remove(...names: string[]): void;
  toggle(name: string, force?: boolean): void;
}

export interface DomNode {
  textContent: string | null;
  append(...nodes: (DomNode | string)[]): void;
  replaceChildren(...nodes: (DomNode | string)[]): void;
}

export interface DomStyle {
  display: string;
  width: string;
}

export interface DomElement extends DomNode {
  readonly children: ArrayLike<DomElement> & Iterable<DomElement>;
  replaceWith(...nodes: DomElement[]): void;
  remove(): void;
  readonly style: DomStyle;
  hidden: boolean;
  disabled: boolean;
  value: string;
  checked: boolean;
  className: string;
  title: string;
  /** 滚动容器用：重画前后保存/恢复滚动位置，避免列表跳动。 */
  scrollTop: number;
  readonly classList: DomClassList;
  addEventListener(type: string, listener: (event: DomEvent) => void): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  focus(): void;
  scrollIntoView?(options:{block:string;behavior:string}):void;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): DomElement[];
}

export interface DomDocument {
  getElementById(id: string): DomElement | null;
  createElement(tag: string): DomElement;
  /** 在 XHTML 命名空间建元素（Zotero 首选项文档的默认命名空间是 XUL）。 */
  createElementNS?(namespaceURI: string, qualifiedName: string): DomElement;
  /** 建 XUL 元素（菜单按钮、menupopup 等只有 XUL 版才有）。 */
  createXULElement?(tag: string): DomElement;
  /** 文档级监听：只用于点空白处收起自绘下拉。 */
  addEventListener?(type: string, listener: (event: DomEvent) => void): void;
}

export const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

export interface DomWindow {
  requestAnimationFrame?(callback: () => void): number;
  cancelAnimationFrame?(handle: number): void;
  document: DomDocument;
  addEventListener(type: string, listener: () => void): void;
  close(): void;
  arguments?: unknown[];
  /** chrome 窗口自带的确认框；用于「一键清除」这类不可逆操作。 */
  confirm?(message: string): boolean;
}

interface GlobalWithDom {
  document?: DomDocument;
  window?: DomWindow;
}

export function currentDocument(): DomDocument | null {
  return (globalThis as GlobalWithDom).document ?? null;
}

export function currentWindow(): DomWindow | null {
  return (globalThis as GlobalWithDom).window ?? null;
}

/** 取必需元素；缺失时抛出带 id 的错误，方便定位 XHTML 与脚本不一致。 */
export function requireElement(doc: DomDocument, id: string): DomElement {
  const element = doc.getElementById(id);
  if (!element) throw new Error(`界面缺少元素 #${id}（XHTML 与脚本不匹配）`);
  return element;
}
