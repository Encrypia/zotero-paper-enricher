import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { JobContext } from '../../src/contracts/jobs.js';
import type { KeywordCatalog, KeywordFrequency } from '../../src/ui/keyword-catalog.js';
import { mountKeywordCatalogWindow } from '../../src/ui/dom/keyword-catalog-window.js';
import { FakeDocument, type FakeElement } from './helpers/fake-dom.js';

const IDS = [
  'keyword-status',
  'keyword-search',
  'keyword-rows',
  'keyword-count',
  'keyword-reload',
  'keyword-merge-box',
  'keyword-merge-label',
  'keyword-merge-target',
  'keyword-merge-confirm',
  'keyword-merge-cancel',
];

function setup(entries: KeywordFrequency[]) {
  const doc = new FakeDocument();
  for (const id of IDS) doc.addElement(id, id.includes('rows') ? 'tbody' : 'div');
  const headCells = doc.addHeaderRow('keyword-head', ['关键词', '文献数', '别名', '操作']);
  const removed: string[] = [];
  let releaseFirst: (() => void) | null = null;
  let firstStarted!: () => void;
  const firstPending = new Promise<void>((resolve) => { firstStarted = resolve; });

  const catalog: KeywordCatalog = {
    async list() {
      return entries;
    },
    async remove(term: string, _ctx: JobContext, onProgress?: (n: number) => void) {
      removed.push(term);
      if (removed.length === 1) {
        onProgress?.(3);
        const gate = new Promise<void>((release) => {
          releaseFirst = release;
        });
        firstStarted();
        await gate;
      }
      onProgress?.(removed.length);
      return removed.length;
    },
    async merge() {
      return 0;
    },
  };

  const dispose = mountKeywordCatalogWindow({ doc: doc.asDomDocument(), catalog });
  return { doc, dispose, removed, firstPending, releaseFirst: () => releaseFirst?.(), headCells };
}

function node(doc: FakeDocument, id: string): FakeElement {
  const element = doc.getElementById(id);
  assert.ok(element, `缺少 #${id}`);
  return element;
}

function rowOf(doc: FakeDocument, term: string): FakeElement {
  const row = node(doc, 'keyword-rows').children.find((child) => child.getAttribute('data-term') === term);
  assert.ok(row, `没有 ${term} 这一行`);
  return row;
}

function deleteButton(doc: FakeDocument, term: string): FakeElement {
  const button = rowOf(doc, term).findAll((element) => element.tag === 'button' && element.textContent === '删除')[0];
  assert.ok(button);
  return button;
}

async function flush(rounds = 8): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await new Promise((resolve) => setTimeout(resolve, 1));
}

describe('关键词列表：删除不再锁住整个窗口', () => {
  it('删除进行中时其它词条仍可继续删除（可并行排队）', async () => {
    const { doc, dispose, removed, firstPending, releaseFirst } = setup([
      { term: 'SPR', aliases: [], documents: 2 },
      { term: 'Raman', aliases: [], documents: 1 },
    ]);
    await flush();

    deleteButton(doc, 'SPR').fire('click');
    await firstPending;
    assert.deepEqual(removed, ['SPR'], '第一条已进入处理');
    assert.equal(rowOf(doc, 'SPR').getAttribute('aria-busy'), 'true');
    assert.equal(deleteButton(doc, 'SPR').disabled, true, '处理中的那一行按钮禁用');

    // 关键点：第一条还没结束时，第二条的删除按钮仍然可用，并且点击真的发起了操作。
    assert.equal(deleteButton(doc, 'Raman').disabled, false, '其它行不应被锁');
    deleteButton(doc, 'Raman').fire('click');
    await flush();
    assert.deepEqual(removed, ['SPR', 'Raman'], '两个删除可以同时排队');

    releaseFirst();
    await flush();
    assert.equal(node(doc, 'keyword-status').textContent.includes('已保存'), true);
    dispose();
  });

  it('同一词条重复点击不会重复提交', async () => {
    const { doc, dispose, removed, firstPending, releaseFirst } = setup([
      { term: 'SPR', aliases: [], documents: 2 },
    ]);
    await flush();
    deleteButton(doc, 'SPR').fire('click');
    deleteButton(doc, 'SPR').fire('click');
    await firstPending;
    await flush();
    assert.deepEqual(removed, ['SPR'], '只提交一次');
    releaseFirst();
    dispose();
  });

  it('处理过程中显示进度文案', async () => {
    const { doc, dispose, firstPending, releaseFirst } = setup([
      { term: 'SPR', aliases: [], documents: 2 },
    ]);
    await flush();
    deleteButton(doc, 'SPR').fire('click');
    await firstPending;
    assert.match(node(doc, 'keyword-status').textContent, /正在处理「SPR」/);
    assert.match(node(doc, 'keyword-status').textContent, /已更新 3 篇/);
    releaseFirst();
    dispose();
  });

  it('点击表头按三态排序，再点一次取消', async () => {
    const { doc, dispose, headCells } = setup([
      { term: 'beta', aliases: [], documents: 1 },
      { term: 'Alpha', aliases: [], documents: 3 },
      { term: 'gamma', aliases: [], documents: 2 },
    ]);
    await flush();
    const order = () => node(doc, 'keyword-rows').children.map((row) => row.getAttribute('data-term'));

    assert.deepEqual(order(), ['beta', 'Alpha', 'gamma'], '默认保持目录顺序');

    headCells[0]?.children[0]?.fire('click');
    assert.deepEqual(order(), ['Alpha', 'beta', 'gamma'], '按关键词正序');
    assert.equal(headCells[0]?.children[0]?.textContent, '关键词 ▲');

    headCells[0]?.children[0]?.fire('click');
    assert.deepEqual(order(), ['gamma', 'beta', 'Alpha'], '按关键词倒序');
    assert.equal(headCells[0]?.children[0]?.textContent, '关键词 ▼');

    headCells[0]?.children[0]?.fire('click');
    assert.deepEqual(order(), ['beta', 'Alpha', 'gamma'], '取消排序回到默认顺序');

    headCells[1]?.children[0]?.fire('click');
    assert.deepEqual(order(), ['beta', 'gamma', 'Alpha'], '按文献数正序');
    headCells[1]?.children[0]?.fire('click');
    assert.deepEqual(order(), ['Alpha', 'gamma', 'beta'], '按文献数倒序');
    dispose();
  });
});
