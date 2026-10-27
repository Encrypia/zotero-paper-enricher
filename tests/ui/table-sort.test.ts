import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DomElement } from '../../src/ui/dom/dom-types.js';
import {
  NO_SORT,
  applySort,
  attachSortableHeaders,
  compareValues,
  nextSortState,
  sortIndicator,
  type SortState,
} from '../../src/ui/dom/table-sort.js';
import { FakeDocument } from './helpers/fake-dom.js';

describe('表头排序：正序 → 倒序 → 取消', () => {
  it('同一列循环三态，换列从正序开始', () => {
    let state: SortState = NO_SORT;
    state = nextSortState(state, 'title');
    assert.deepEqual(state, { key: 'title', direction: 'asc' });
    state = nextSortState(state, 'title');
    assert.deepEqual(state, { key: 'title', direction: 'desc' });
    state = nextSortState(state, 'title');
    assert.deepEqual(state, { key: null, direction: 'asc' });
    state = nextSortState(nextSortState(state, 'title'), 'documents');
    assert.deepEqual(state, { key: 'documents', direction: 'asc' });
  });

  it('指示符只在当前排序列上出现', () => {
    const state: SortState = { key: 'documents', direction: 'desc' };
    assert.equal(sortIndicator(state, 'documents'), ' ▼');
    assert.equal(sortIndicator({ key: 'documents', direction: 'asc' }, 'documents'), ' ▲');
    assert.equal(sortIndicator(state, 'term'), '');
  });

  it('数字按数值、字符串按本地化顺序比较', () => {
    assert.ok(compareValues(2, 10) < 0);
    assert.ok(compareValues('file2', 'file10') < 0, '数字感知');
  });

  it('空值恒排在最后，正序倒序都一样', () => {
    const rows = [
      { name: 'B', value: 2 },
      { name: '无', value: null },
      { name: 'A', value: 1 },
    ];
    const asc = applySort(rows, { key: 'value', direction: 'asc' }, (row) => row.value);
    assert.deepEqual(asc.map((row) => row.name), ['A', 'B', '无']);
    const desc = applySort(rows, { key: 'value', direction: 'desc' }, (row) => row.value);
    assert.deepEqual(desc.map((row) => row.name), ['B', 'A', '无']);
  });

  it('取消排序时保持原始顺序', () => {
    const rows = [{ value: 2 }, { value: 1 }];
    assert.deepEqual(applySort(rows, NO_SORT, (row) => row.value), rows);
  });

  it('表头标签点击会回传三态状态并更新文字', () => {
    const doc = new FakeDocument();
    const cells = doc.addHeaderRow('head', ['期刊', '文献数']);
    const states: SortState[] = [];
    attachSortableHeaders({
      doc: doc.asDomDocument(),
      headerRow: doc.getElementById('head') as unknown as DomElement,
      columns: [
        { key: 'title', label: '期刊' },
        { key: 'documents', label: '文献数' },
      ],
      onChange: (state) => states.push(state),
    });

    const firstButton = cells[0]?.children[0];
    assert.ok(firstButton, '表头里应生成排序标签');
    assert.equal(firstButton.tag, 'span', '用 span 而不是 button，避免被 controls.css 的按钮样式画成框');
    assert.equal(firstButton.getAttribute('role'), 'button');
    assert.equal(firstButton.textContent, '期刊');

    firstButton.fire('click');
    assert.deepEqual(states.at(-1), { key: 'title', direction: 'asc' });
    assert.equal(firstButton.textContent, '期刊 ▲');

    firstButton.fire('click');
    assert.deepEqual(states.at(-1), { key: 'title', direction: 'desc' });
    assert.equal(firstButton.textContent, '期刊 ▼');

    firstButton.fire('click');
    assert.deepEqual(states.at(-1), { key: null, direction: 'asc' });
    assert.equal(firstButton.textContent, '期刊');

    // 换列：另一列从正序开始，原列的指示符消失。
    cells[1]?.children[0]?.fire('click');
    assert.deepEqual(states.at(-1), { key: 'documents', direction: 'asc' });
    assert.equal(firstButton.textContent, '期刊');
    assert.equal(cells[1]?.children[0]?.textContent, '文献数 ▲');
  });
});
