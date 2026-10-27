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

function setup(options: { journalInfo?: (title: string) => { aliases: string[]; issn: string | null; quartile: string | null; impactFactor: number | null; updatedAt: string | null } | null } = {}) {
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
  doc.addElement('rows', 'tbody');
  doc.addElement('search', 'input');
  doc.addElement('btn-clear', 'button');
  const headCells = doc.addHeaderRow('top-head', ['期刊', '简称 / 别名', 'ISSN', '分区', 'IF', '更新时间', '操作']);

  const saved: string[][] = [];
  const handle = mountTopJournalsWindow({
    doc: doc.asDomDocument(),
    builtinLists: LISTS,
    journalInfo: options.journalInfo,
    onSave: (list) => saved.push(list),
    onReload: () => undefined,
  });
  return { doc, handle, saved, headCells };
}

function node(doc: FakeDocument, id: string): FakeElement {
  const element = doc.getElementById(id);
  assert.ok(element, `缺少 #${id}`);
  return element;
}

describe('Top 期刊名单窗口的内置名单选择', () => {
  it('筛选后删除指定期刊立即保存，清空保存空名单，内置名单仍可重新加入', () => {
    const { doc, handle, saved } = setup();
    handle.setList(['Nature', 'Science', 'Cell']);
    const search = node(doc, 'search'); search.value = 'SCI'; search.fire('input');
    assert.equal(node(doc, 'count').textContent, '1/3 条');
    const rows = node(doc, 'rows');
    assert.equal(rows.children[0]?.getAttribute('data-title'), 'Science');
    // 期刊 | 简称·别名 | ISSN | 分区 | IF | 更新时间 | 操作
    rows.children[0]!.children[6]!.children[0]!.fire('click');
    assert.deepEqual(saved.at(-1), ['Nature', 'Cell']);
    node(doc, 'btn-clear').fire('click');
    assert.deepEqual(saved.at(-1), []);
    assert.equal(node(doc, 'list').value, '');
    assert.equal(node(doc, 'btn-clear').disabled, true);
    search.value = ''; search.fire('input');
    node(doc, 'btn-add-builtin').fire('click');
    assert.deepEqual(saved.at(-1), ['Nature', 'Science']);
    assert.equal(node(doc, 'btn-clear').disabled, false);
  });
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

  it('名单表的列与期刊信息一致（没有 Top 列），点表头可排序', () => {
    const info: Record<string, { aliases: string[]; issn: string | null; quartile: string | null; impactFactor: number | null; updatedAt: string | null }> = {
      Cell: { aliases: ['细胞'], issn: '0092-8674', quartile: '1区', impactFactor: 45.5, updatedAt: '2026-10-01' },
      Nature: { aliases: [], issn: '0028-0836', quartile: '1区', impactFactor: 50.5, updatedAt: '2026-10-02' },
      Science: { aliases: [], issn: '0036-8075', quartile: '1区', impactFactor: 44.7, updatedAt: '2026-10-03' },
    };
    const { doc, handle, headCells } = setup({ journalInfo: (title) => info[title] ?? null });
    handle.setList(['Cell', 'Nature', 'Science']);
    const rows = () => node(doc, 'rows').children;
    const order = () => rows().map((row) => row.getAttribute('data-title'));

    // 表头 7 列，最后一列是操作；排序标签是 span 而不是按钮（不会出现框）。
    assert.equal(headCells.length, 7);
    assert.equal(headCells[0]?.children[0]?.tag, 'span');
    assert.equal(headCells[0]?.children[0]?.getAttribute('role'), 'button');

    // 其余列取本地期刊信息（最后一列是操作按钮，文本在子节点里）
    const first = rows()[0]!;
    assert.deepEqual(
      first.children.slice(0, 6).map((cell) => cell.textContent),
      ['Cell', '细胞', '0092-8674', '1区', '45.5', '2026-10-01'],
    );
    assert.ok(first.children[6]!.findAll((node) => node.tag === 'button' && node.textContent === '删除').length);

    // 点「IF」表头：正序 → 倒序 → 取消
    headCells[4]?.children[0]?.fire('click');
    assert.deepEqual(order(), ['Science', 'Cell', 'Nature']);
    assert.equal(headCells[4]?.children[0]?.textContent, 'IF ▲');
    headCells[4]?.children[0]?.fire('click');
    assert.deepEqual(order(), ['Nature', 'Cell', 'Science']);
    headCells[4]?.children[0]?.fire('click');
    assert.deepEqual(order(), ['Cell', 'Nature', 'Science'], '取消排序回到名单顺序');

    // 按 ISSN 排序也能用
    headCells[2]?.children[0]?.fire('click');
    assert.deepEqual(order(), ['Nature', 'Science', 'Cell']);
  });

  it('目录里没有的期刊只显示刊名，其余列为空', () => {
    const { doc, handle } = setup({ journalInfo: () => null });
    handle.setList(['Unknown Journal']);
    const row = node(doc, 'rows').children[0]!;
    assert.deepEqual(
      row.children.slice(0, 6).map((cell) => cell.textContent),
      ['Unknown Journal', '', '', '', '', ''],
    );
    assert.ok(row.children[6]!.findAll((node) => node.tag === 'button').length, '操作列仍有删除按钮');
  });
});
