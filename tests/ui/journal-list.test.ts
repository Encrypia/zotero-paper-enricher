import assert from 'node:assert/strict';
import test from 'node:test';
import { createManualJournalList } from '../../src/app/adapters/manual-journal-list.js';
import { mountJournalList } from '../../src/ui/dom/journal-list.js';
import type { JournalListEditor } from '../../src/app/adapters/manual-journal-list.js';
import { createWorkIdentity } from '../../src/contracts/identity.js';
import { createMockServices, fixtureItemRef } from '../../src/contracts/mocks/index.js';
import { createMockJobContext } from '../../src/contracts/mocks/index.js';
import { FakeDocument } from '../ui/helpers/fake-dom.js';

const options = [
  { journalKey: '2041-1723', title: 'Nature Communications', quartile: 'Q1 / 1区', impactFactor: 16.6 },
  { journalKey: '0036-8075', title: 'Science', quartile: 'Q1 / 1区', impactFactor: 56.9 },
  { journalKey: '1234-5678', title: 'Journal of Tests', quartile: 'Q3 / 4区', impactFactor: 1.2 },
];

function mount(rows: import('../../src/app/adapters/manual-journal-list.js').JournalListRow[] = [{ originalKey: null, journalKey: null, journalTitle: '', quartile: null, impactFactor: null }]) {
  const doc = new FakeDocument();
  for (const id of ['title', 'heading', 'head', 'rows', 'save', 'status', 'close']) doc.addElement(id);
  const state: { saved: unknown; messages: string[] } = { saved: null, messages: [] };
  const editor: JournalListEditor = {
    title: 'A paper',
    rows,
    options: options.map(option => ({ ...option, impactFactor: String(option.impactFactor) })),
    save: async input => { state.saved = input.map(row => ({ ...row })); return { ok: true, message: 'saved' }; },
    cancel: () => { state.messages.push('cancel'); },
  };
  const dispose = mountJournalList(doc.asDomDocument(), editor);
  const row = (index: number) => doc.getElementById('rows')!.children[index]!;
  const inputs = (index: number) => row(index).findAll(element => element.tag === 'input');
  const input = (index: number) => inputs(index)[0]!;
  const suggest = (index: number) => row(index).findAll(element => String(element.className).includes('journal-suggest'))[0]!;
  const choices = (index: number) => suggest(index).children.filter(child => String(child.className).includes('journal-option'));
  const type = (index: number, text: string) => { const box = input(index); box.value = text; box.fire('input'); };
  const save = async () => { doc.getElementById('save')!.fire('click'); await new Promise(resolve => setTimeout(resolve, 0)); return state.saved as Array<{ journalKey: string | null; journalTitle: string; quartile: string | null; impactFactor: string | null }>; };
  return { doc, dispose, row, input, suggest, choices, type, save };
}

test('空输入列出库内期刊，输入即按刊名过滤', () => {
  const f = mount();
  f.input(0).fire('focus');
  assert.ok(f.choices(0).length >= 3, '聚焦应列出库内期刊');
  f.type(0, 'science');
  const labels = f.choices(0).map(choice => choice.textContent);
  assert.ok(labels.some(label => String(label).includes('Science')), `应匹配 Science：${labels.join(' / ')}`);
  f.dispose();
});

test('选中期刊后分区与 IF 自动填上，且两列只读', async () => {
  const f = mount();
  f.type(0, 'nature comm');
  const choice = f.choices(0).find(item => String(item.getAttribute('data-journal-key')) === '2041-1723')!;
  assert.ok(choice, '应能匹配到 Nature Communications');
  choice.fire('mousedown');
  assert.equal(f.input(0).value, 'Nature Communications', '名称跟着变成库内期刊名');
  const cells = f.row(0).children;
  assert.equal(cells[2]!.textContent, 'Q1 / 1区', '分区自动填上');
  assert.equal(cells[3]!.textContent, '16.6', 'IF 自动填上');
  // 分区 / IF 是只读文本，没有输入框。
  assert.equal(cells[2]!.findAll(element => element.tag === 'input').length, 0, '分区不可编辑');
  assert.equal(cells[3]!.findAll(element => element.tag === 'input').length, 0, 'IF 不可编辑');
  const saved = await f.save();
  assert.equal(saved?.[0]!.journalKey, '2041-1723');
  assert.equal(saved?.[0]!.quartile, 'Q1 / 1区');
  f.dispose();
});

test('回车取第一个匹配；无匹配时恢复原值', async () => {
  const f = mount([{ originalKey: '0036-8075', journalKey: '0036-8075', journalTitle: 'Science', quartile: 'Q1 / 1区', impactFactor: '56.9' }]);
  f.type(0, 'journal of');
  f.input(0).fire('keydown', { key: 'Enter' });
  assert.equal(f.input(0).value, 'Journal of Tests', '回车选第一个匹配');
  assert.equal(f.row(0).children[3]!.textContent, '1.2', 'IF 随选择更新');

  f.type(0, 'No Such Journal Xyz');
  f.input(0).fire('keydown', { key: 'Enter' });
  assert.equal(f.input(0).value, 'Science', '无匹配时恢复原值');
  f.dispose();
});

test('清空按钮把这一行的期刊与分区/IF 一起清掉', () => {
  const f = mount([{ originalKey: '0036-8075', journalKey: '0036-8075', journalTitle: 'Science', quartile: 'Q1 / 1区', impactFactor: '56.9' }]);
  const clear = f.row(0).findAll(element => element.tag === 'button' && element.textContent === '清空')[0]!;
  clear.fire('click');
  assert.equal(f.input(0).value, '');
  assert.equal(f.row(0).children[2]!.textContent, '—');
  assert.equal(f.row(0).children[3]!.textContent, '—');
  f.dispose();
});

test('适配器：按条目刊名匹配库内期刊，保存时写入 pe-journal 行', async () => {
  const { services } = createMockServices();
  const writes: Array<{ key: string; value: string }> = [];
  services.storage.extra = {
    readExtra: async () => ({ status: 'success', value: '', attempts: [], provenance: null } as never),
    writeExtraLine: async (_ref: unknown, key: string, value: string) => {
      writes.push({ key, value });
      return { status: 'success', value: { status: 'written', reason: '', undoToken: null }, attempts: [], provenance: null } as never;
    },
  } as never;
  services.storage.resolveIdentity = (async () => ({
    status: 'success',
    value: createWorkIdentity({
      item: fixtureItemRef(), doi: '10.1000/x', title: 'A paper', authors: [], year: 2024, matchedBy: ['doi'], matchConfidence: 1,
      journal: { issn: null, issnL: null, title: 'Nature Communications', aliases: [] },
    }),
    attempts: [], provenance: null,
  })) as never;

  let editor: JournalListEditor | null = null;
  const open = createManualJournalList(
    services.storage,
    { list: async () => options.map(option => ({ ...option })) },
    {} as never,
    value => { editor = value; return { close() {} }; },
  );
  const pending = open(fixtureItemRef(), null, createMockJobContext());
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(editor, '应打开期刊窗口');
  assert.equal((editor as JournalListEditor).rows[0]!.journalTitle, 'Nature Communications', '默认按条目刊名匹配');
  assert.equal((editor as JournalListEditor).rows[0]!.quartile, 'Q1 / 1区', '分区来自库内期刊');
  assert.equal((editor as JournalListEditor).rows[0]!.impactFactor, '16.6', 'IF 来自库内期刊');
  const chosen = [{ ...(editor as JournalListEditor).rows[0]!, journalKey: '0036-8075', journalTitle: 'Science', quartile: 'Q1 / 1区', impactFactor: '56.9' }];
  const result = await (editor as JournalListEditor).save(chosen);
  assert.equal(result.ok, true);
  await pending;
  assert.deepEqual(writes, [{ key: 'pe-journal', value: '0036-8075' }], '选中期刊写入 pe-journal');
});
