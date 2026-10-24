import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadBuiltinTopLists, mergeTopJournals } from '../../src/app/top-lists.js';

const FILES: Record<string, string> = {
  'chrome://paper-enricher/content/top-lists/index.json': JSON.stringify({
    schemaVersion: '1.0',
    lists: [
      { scheme: 'ccf', label: 'CCF A 类期刊', edition: '2026', editionYear: 2026, journalCount: 2, file: 'ccf.json' },
      { scheme: 'broken', label: '损坏的名单', edition: null, editionYear: null, journalCount: 1, file: 'missing.json' },
    ],
  }),
  'chrome://paper-enricher/content/top-lists/ccf.json': JSON.stringify({
    displayLabel: 'CCF A 类期刊',
    edition: '2026',
    journals: ['Nature', 'Science', ''],
  }),
};

const reader = {
  getContentsFromURL(url: string): string {
    const value = FILES[url];
    if (value === undefined) throw new Error(`no such url: ${url}`);
    return value;
  },
};

describe('内置 Top 名单读取', () => {
  it('按索引读取名单，跳过缺失文件与空标题', () => {
    const lists = loadBuiltinTopLists(reader);
    assert.equal(lists.length, 1, '缺文件的名单应被跳过');
    assert.equal(lists[0]?.scheme, 'ccf');
    assert.deepEqual(lists[0]?.journals, ['Nature', 'Science']);
    assert.equal(lists[0]?.editionYear, 2026);
  });

  it('index.json 读不到时返回空数组而不是抛错', () => {
    assert.deepEqual(loadBuiltinTopLists({ getContentsFromURL: () => '' }), []);
    assert.deepEqual(loadBuiltinTopLists({}), []);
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
