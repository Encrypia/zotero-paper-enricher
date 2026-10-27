import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { builtinTopLists, mergeTopJournals } from '../../src/app/top-lists.js';

describe('内置 Top 名单', () => {
  it('随 bundle 内联，中文标签与期刊条目都完好', () => {
    const lists = builtinTopLists();
    assert.ok(lists.length >= 4, `内置名单数量异常：${lists.length}`);
    for (const list of lists) {
      assert.ok(list.scheme.length > 0);
      assert.ok(list.label.length > 0);
      assert.ok(list.journals.length > 0, `${list.scheme} 没有条目`);
      // 乱码检测：正常中文标签不会出现替换字符。
      assert.equal(list.label.includes('\uFFFD'), false, `${list.scheme} 标签出现替换字符`);
      assert.equal(
        list.journals.some((title) => title.includes('\uFFFD')),
        false,
        `${list.scheme} 条目乱码`,
      );
    }
    const schemes = lists.map((list) => list.scheme);
    for (const expected of ['nature_index', 'ccf', 'ft50', 'utd24']) {
      assert.ok(schemes.includes(expected), `缺少内置名单 ${expected}`);
    }
    // 中科院名单已按用户要求移除；它仍在指标（分区）里使用，但不作为内置 Top 名单。
    assert.equal(schemes.includes('cas_top'), false, '不应再内置中科院 TOP 名单');
    assert.equal(schemes[0], 'nature_index', 'Nature Index 必须排第一（默认名单）');
  });

  it('返回副本，改动不会污染常量', () => {
    const first = builtinTopLists();
    first[0]?.journals.push('第X条');
    const second = builtinTopLists();
    assert.equal(second[0]?.journals.includes('第X条'), false);
  });
});

describe('名单合并', () => {
  it('按大小写去重追加，保留原顺序', () => {
    const merged = mergeTopJournals(['Nature'], ['nature', 'Science', ' nature ']);
    assert.deepEqual(merged, ['Nature', 'Science']);
  });

  it('空输入不影响结果', () => {
    assert.deepEqual(mergeTopJournals([], []), []);
    assert.deepEqual(mergeTopJournals(['A'], []), ['A']);
    assert.deepEqual(mergeTopJournals([], ['B']), ['B']);
  });
});
