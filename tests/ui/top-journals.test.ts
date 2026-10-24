import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTopJournalList } from '../../src/ui/dom/top-journals-window.js';

describe('Top 期刊名单解析', () => {
  it('忽略空行与注释行，保留顺序', () => {
    const list = parseTopJournalList('Nature\n\n# 注释\n  Science  \n');
    assert.deepEqual(list, ['Nature', 'Science']);
  });

  it('忽略大小写去重，保留首次写法', () => {
    const list = parseTopJournalList('Nature\nnature\nNATURE');
    assert.deepEqual(list, ['Nature']);
  });

  it('空输入得到空名单', () => {
    assert.deepEqual(parseTopJournalList(''), []);
    assert.deepEqual(parseTopJournalList('\n\n'), []);
  });
});
