import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DomDocument, DomElement, DomEvent } from '../../src/ui/dom/dom-types.js';
import {
  mountTopJournalsWindow,
  type BuiltinTopListOption,
} from '../../src/ui/dom/top-journals-window.js';

/**
 * 最小 fake DOM：只实现 Top 名单窗口真正用到的那几个成员。
 *
 * 这里不复用 XUL 的 fake 运行时——窗口是 XHTML 文档，元素行为（textContent、
 * replaceChildren、hidden）与 XUL 不同，混用会掩盖原生控件的问题。
 */
class FakeNode {
  textContent = '';
  className = '';
  title = '';
  hidden = false;
  disabled = false;
  value = '';
  focused = false;
  readonly attributes = new Map<string, string>();
  readonly children: FakeNode[] = [];
  private readonly listeners = new Map<string, Array<(event: DomEvent) => void>>();

  constructor(readonly tag: string) {}

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  append(...nodes: FakeNode[]): void {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: FakeNode[]): void {
    this.children.length = 0;
    this.children.push(...nodes);
  }
  addEventListener(type: string, listener: (event: DomEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  focus(): void {
    this.focused = true;
  }
  querySelector(): DomElement | null {
    return null;
  }
  querySelectorAll(): DomElement[] {
    return [];
  }
  fire(type: string, event: Partial<DomEvent> = {}): void {
    const payload: DomEvent = { preventDefault: () => undefined, target: this, ...event };
    for (const listener of this.listeners.get(type) ?? []) listener(payload);
  }
}

class FakeDocument {
  private readonly byId = new Map<string, FakeNode>();
  private readonly listeners = new Map<string, Array<(event: DomEvent) => void>>();

  createElement(tag: string): FakeNode {
    return new FakeNode(tag);
  }
  createElementNS(_namespace: string, tag: string): FakeNode {
    return new FakeNode(tag);
  }
  addElement(id: string, tag = 'div'): FakeNode {
    const element = new FakeNode(tag);
    element.attributes.set('id', id);
    this.byId.set(id, element);
    return element;
  }
  getElementById(id: string): FakeNode | null {
    return this.byId.get(id) ?? null;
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
}

const LISTS: BuiltinTopListOption[] = [
  { scheme: 'cas_top', label: '中科院分区 TOP', edition: '2025', journals: ['Nature', 'Science'] },
  { scheme: 'ccf', label: 'CCF A 类期刊', edition: null, journals: ['Nature', 'Cell'] },
];

function setup() {
  const doc = new FakeDocument();
  doc.addElement('config-status', 'p');
  doc.addElement('list', 'textarea');
  doc.addElement('count', 'span');
  doc.addElement('btn-save', 'button');
  doc.addElement('btn-reload', 'button');
  doc.addElement('builtin-toggle', 'button');
  const menuElement = doc.addElement('builtin-menu', 'div');
  menuElement.hidden = true; // 与 xhtml 里的 hidden 属性一致
  doc.addElement('btn-add-builtin', 'button');
  doc.addElement('builtin-hint', 'span');

  const saved: string[][] = [];
  const handle = mountTopJournalsWindow({
    doc: doc as unknown as DomDocument,
    builtinLists: LISTS,
    onSave: (list) => saved.push(list),
    onReload: () => undefined,
  });
  return { doc, handle, saved };
}

function node(doc: FakeDocument, id: string): FakeNode {
  const element = doc.getElementById(id);
  assert.ok(element, `缺少 #${id}`);
  return element;
}

describe('Top 期刊名单窗口的内置名单选择', () => {
  it('默认选中第一份名单，并显示它的中文名', () => {
    const { doc } = setup();
    const toggle = node(doc, 'builtin-toggle');
    assert.equal(toggle.textContent, '中科院分区 TOP ▾');
    assert.equal(node(doc, 'builtin-hint').textContent, '共 2 条 · 2025');
    assert.equal(node(doc, 'builtin-menu').children.length, 2);
    assert.equal(node(doc, 'builtin-menu').hidden, true, '展开前保持收起');
  });

  it('点开关才展开，点空白处收起', () => {
    const { doc } = setup();
    const toggle = node(doc, 'builtin-toggle');
    const menu = node(doc, 'builtin-menu');

    toggle.fire('click');
    assert.equal(menu.hidden, false);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');

    doc.fire('click');
    assert.equal(menu.hidden, true);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  });

  it('点第二份名单后按钮与提示都跟着变，菜单收起', () => {
    const { doc } = setup();
    const toggle = node(doc, 'builtin-toggle');
    const menu = node(doc, 'builtin-menu');
    toggle.fire('click');

    const second = menu.children[1] as FakeNode;
    assert.ok(second);
    assert.equal(second.textContent, 'CCF A 类期刊');
    second.fire('click');

    assert.equal(toggle.textContent, 'CCF A 类期刊 ▾');
    assert.equal(node(doc, 'builtin-hint').textContent, '共 2 条');
    assert.equal(menu.hidden, true);
    assert.equal(menu.children[1]?.getAttribute('aria-selected'), 'true');
    assert.equal(menu.children[0]?.getAttribute('aria-selected'), 'false');
  });

  it('一键加入用的是当前选中的名单', () => {
    const { doc, saved } = setup();
    const menu = node(doc, 'builtin-menu');
    (menu.children[1] as FakeNode).fire('click');
    node(doc, 'btn-add-builtin').fire('click');

    const list = node(doc, 'list');
    assert.deepEqual(list.value.split('\n'), ['Nature', 'Cell']);
    assert.deepEqual(saved.at(-1), ['Nature', 'Cell']);
  });

  it('没有内置名单时按钮禁用而不是点了没反应', () => {
    const doc = new FakeDocument();
    for (const id of [
      'config-status',
      'list',
      'count',
      'btn-save',
      'btn-reload',
      'builtin-toggle',
      'builtin-menu',
      'btn-add-builtin',
      'builtin-hint',
    ]) {
      doc.addElement(id);
    }
    mountTopJournalsWindow({
      doc: doc as unknown as DomDocument,
      builtinLists: [],
      onSave: () => undefined,
      onReload: () => undefined,
    });
    assert.equal(node(doc, 'builtin-toggle').disabled, true);
    assert.equal(node(doc, 'btn-add-builtin').disabled, true);
    assert.equal(node(doc, 'builtin-hint').textContent, '没有可用的内置名单');
  });
});
