/**
 * 窗口 DOM 测试用的最小 fake DOM。
 *
 * 只实现本项目窗口脚本真正用到的成员：`createElement(NS)`、`getElementById`、
 * `textContent/className/title/hidden/disabled/value`、`append/replaceChildren`、
 * 属性读写与事件派发。**不**模拟布局与样式，也不接触真实 Zotero。
 */
import type { DomDocument, DomEvent } from '../../../src/ui/dom/dom-types.js';

export class FakeElement {
  textContent = '';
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
  private readonly listeners = new Map<string, Array<(event: DomEvent) => void>>();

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
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    this.children.push(...nodes);
  }
  addEventListener(type: string, listener: (event: DomEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  focus(): void {
    this.focusCount += 1;
  }
  querySelector(): null {
    return null;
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
  buttonByText(text: string): FakeElement | null {
    return (
      this.findAll(
        (element) => element.tag === 'button' && element.textContent.trim() === text,
      )[0] ?? null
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
