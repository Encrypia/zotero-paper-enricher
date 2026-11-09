/**
 * 窗口 DOM 测试用的最小 fake DOM。
 *
 * 只实现本项目窗口脚本真正用到的成员：`createElement(NS)`、`getElementById`、
 * `textContent/className/title/hidden/disabled/value`、`append/replaceChildren`、
 * 属性读写与事件派发。**不**模拟布局与样式，也不接触真实 Zotero。
 */
import type { DomDocument, DomEvent } from '../../../src/ui/dom/dom-types.js';

export class FakeElement {
  readonly style={width:'',display:''};
  /**
   * 与真实 DOM 一致：返回「自身文本 + 子节点文本」。
   *
   * 窗口脚本用 `cell.textContent` 判断「这一格的内容变没变」，所以测试里也必须能看到
   * 子节点（`span`/`a`）里的文字，否则绿色更新标记永远测不出来。
   * `textContent = x` 相当于用文本节点替换全部子节点（同真实 DOM）。
   */
  private ownText = '';
  get textContent(): string {
    return this.ownText + this.children.map(child => child.textContent).join('');
  }
  set textContent(value: string) {
    this.ownText = String(value ?? '');
    for (const node of this.children) node.parent = null;
    this.children.length = 0;
  }
  className = '';
  title = '';
  hidden = false;
  disabled = false;
  value = '';
  checked = false;
  scrollTop = 0;
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  focusCount = 0;
  scrollCount = 0;
  scrollIntoView() { this.scrollCount += 1; }
  private readonly listeners = new Map<string, Array<(event: DomEvent) => void>>();
  private parent: FakeElement | null = null;

  constructor(readonly tag: string) {
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) { node.remove(); node.parent = this; }
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const node of this.children) node.parent = null;
    this.children.length = 0;
    this.ownText = '';
    this.append(...nodes);
  }
  remove(): void {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) this.parent.children.splice(index, 1);
    this.parent = null;
  }
  replaceWith(...nodes: FakeElement[]): void {
    const parent = this.parent;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    for (const node of nodes) { node.remove(); node.parent = parent; }
    parent.children.splice(index, 1, ...nodes);
    this.parent = null;
  }
  addEventListener(type: string, listener: (event: DomEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  focus(): void {
    this.focusCount += 1;
  }
  querySelector(selector: string): FakeElement | null {
    return selector.startsWith('.') ? this.findAll(node=>node!==this&&node.className.split(/\s+/).includes(selector.slice(1)))[0]??null : null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const cells = (this as unknown as { thCells?: FakeElement[] }).thCells;
    return selector === 'th' && cells ? cells : [];
  }
  /** 派发事件；`target` 默认是自身，模拟真实事件的目标节点。 */
  fire(type: string, event: Partial<DomEvent> = {}): void {
    const payload: DomEvent = { preventDefault: () => undefined, target: this, ...event };
    for (const listener of this.listeners.get(type) ?? []) listener(payload);
  }
  /** 深度优先查找满足条件的后代（含自身）。 */
  findAll(predicate: (element: FakeElement) => boolean): FakeElement[] {
    const found: FakeElement[] = [];
    if (predicate(this)) found.push(this);
    for (const child of this.children) found.push(...child.findAll(predicate));
    return found;
  }
  /** 按标签取第一个后代。 */
  firstByTag(tag: string): FakeElement | null {
    return this.findAll((element) => element.tag === tag)[0] ?? null;
  }
  /** 按可见文字取按钮。 */
  /**
   * 按可见文字取按钮。
   *
   * 真实界面里按钮常是「文字 + 状态图标 span」，`textContent` 会把图标也带出来；
   * 这里允许图标后缀，按文字仍能取到按钮。
   */
  buttonByText(text: string): FakeElement | null {
    const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const withIcon = new RegExp(`^${escape(text)}\\s*[?√×!✕✓✗]+$`, 'u');
    return (
      this.findAll((element) => {
        if (element.tag !== 'button') return false;
        const label = element.textContent.trim();
        return label === text || withIcon.test(label);
      })[0] ?? null
    );
  }
}

export class FakeDocument {
  private readonly byId = new Map<string, FakeElement>();
  private readonly listeners = new Map<string, Array<(event: DomEvent) => void>>();

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }
  createElementNS(_namespace: string, tag: string): FakeElement {
    return new FakeElement(tag);
  }
  addElement(id: string, tag = 'div'): FakeElement {
    const element = new FakeElement(tag);
    element.setAttribute('id', id);
    this.byId.set(id, element);
    return element;
  }
  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }
  /** 造一行表头：`querySelectorAll('th')` 会返回这些单元格，供排序表头使用。 */
  addHeaderRow(id: string, labels: readonly string[]): FakeElement[] {
    const cells = labels.map((label) => {
      const cell = new FakeElement('th');
      cell.textContent = label;
      return cell;
    });
    const row = new FakeElement('tr');
    row.setAttribute('id', id);
    (row as unknown as { thCells: FakeElement[] }).thCells = cells;
    this.byId.set(id, row);
    return cells;
  }
  addEventListener(type: string, listener: (event: DomEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  fire(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ preventDefault: () => undefined, target: this });
    }
  }
  asDomDocument(): DomDocument {
    return this as unknown as DomDocument;
  }
}
