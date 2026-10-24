import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeDocument, type FakeElement } from './helpers/fake-dom.js';
import {
  mountTopJournalsWindow,
  type BuiltinTopListOption,
} from '../../src/ui/dom/top-journals-window.js';

// 窗口是 XHTML 文档，元素行为（textContent、replaceChildren、hidden）与 XUL 不同，
// 所以用专门的 fake DOM 而不复用 XUL 的 fake 运行时。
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
    doc: doc.asDomDocument(),
    builtinLists: LISTS,
    onSave: (list) => saved.push(list),
    onReload: () => undefined,
  });
  return { doc, handle, saved };
}

function node(doc: FakeDocument, id: string): FakeElement {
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

    const second = menu.children[1] as FakeElement;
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
    (menu.children[1] as FakeElement).fire('click');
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
      doc: doc.asDomDocument(),
      builtinLists: [],
      onSave: () => undefined,
      onReload: () => undefined,
    });
    assert.equal(node(doc, 'builtin-toggle').disabled, true);
    assert.equal(node(doc, 'btn-add-builtin').disabled, true);
    assert.equal(node(doc, 'builtin-hint').textContent, '没有可用的内置名单');
  });
});
