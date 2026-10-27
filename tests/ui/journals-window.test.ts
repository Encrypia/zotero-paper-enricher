import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeDocument } from './helpers/fake-dom.js';
import { mountJournalsWindow } from '../../src/ui/dom/journals-window.js';
import { summarizeJournal } from '../../src/ui/journal-catalog.js';
import { metric } from './helpers.js';

test('删除后物理移除旧行并复用剩余行，清空后不残留期刊条目',()=>{
  const doc=new FakeDocument();
  for(const id of ['rows','config-status','progress','btn-reload','btn-update-all','btn-cancel'])doc.addElement(id);
  const view=mountJournalsWindow({doc:doc.asDomDocument(),onReload(){},onUpdateAll(){},onCancel(){}});
  const a=summarizeJournal('A',[metric('jif',null,{value:1})]),b=summarizeJournal('B',[metric('jif',null,{value:2})]);
  const model={entries:[a,b],statusLine:'',busy:false,progress:{completed:0,total:0}};
  view.render(model);
  const body=doc.getElementById('rows')!,kept=body.children[1]!;
  view.render({...model,entries:[b]});
  assert.equal(body.children.length,1);
  assert.equal(body.children[0],kept);
  view.render({...model,entries:[]});
  assert.ok(body.children.every(row=>!row.getAttribute('data-key')));
});

test('一刊一行展示各体系与更新日期，更新进度不重建整张表', () => {
  const doc = new FakeDocument();
  for (const id of ['rows','config-status','progress','btn-reload','btn-update-all','btn-cancel']) doc.addElement(id);
  const view = mountJournalsWindow({ doc: doc.asDomDocument(), onReload() {}, onUpdateAll() {}, onCancel() {} });
  const entry = summarizeJournal('A', [metric('jif', null, { value: 7, metricYear: 2025 }), metric('jcr_quartile', 'Q1', { metricYear: 2026 }), metric('cas_major', '1区', { metricYear: 2025 })]);
  const other = summarizeJournal('B', [metric('jif', null, { value: 1 })]);
  const model = { entries: [entry, other], statusLine: '测试', busy: true, progress: { completed: 0, total: 2 } };
  view.render(model);
  const rows = doc.getElementById('rows')!;
  const first = rows.children[0]!;
  const second = rows.children[1]!;
  assert.equal(first.children.length,8, '期刊 | 简称·别名 | ISSN | 分区 | IF | Top | 更新时间 | 操作');
  assert.equal(first.children[4]!.textContent,'7.0');
  assert.equal(first.children[5]!.textContent,'');
  assert.ok(first.children[6]!.textContent);
  const children = [...first.children];
  view.render({ ...model, progress: { completed: 1, total: 2 } });
  assert.deepEqual(first.children, children, '只更新进度不重建行');
  view.render({ ...model, entries: [summarizeJournal('A', [metric('jif', null, { value: 8 })]), other] });
  assert.equal(rows.children[0], first);
  assert.equal(rows.children[1], second);
});

test('期刊列表七列数据加操作列，Top 为火焰或空，模板更新复用行，进度条与操作独立', () => {
  const doc=new FakeDocument();
  for(const id of ['rows','config-status','progress','progress-meter','btn-fill-missing','btn-update-all','btn-cancel'])doc.addElement(id);
  let filled=0,updated=0,stopped=0;
  const view=mountJournalsWindow({doc:doc.asDomDocument(),onReload(){},onFillMissing(){filled++},onUpdateAll(){updated++},onCancel(){stopped++}});
  const metrics=[metric('cas_major','1区',{topJournal:true}),metric('cas_minor','2区'),metric('jcr_quartile','Q1'),metric('jif',null,{value:7.3})];
  const entry=summarizeJournal('A',metrics);
  const model={entries:[entry],metricTemplate:'{cas_major}，{cas_minor}，JCR {jcr_quartile}',statusLine:'',busy:false,progress:{completed:2,total:3}};
  view.render(model);const row=doc.getElementById('rows')!.children[0]!;
  assert.equal(row.children.length,8, '7 列数据 + 操作列');assert.equal(row.children[3]!.textContent,'1区，2区，JCR Q1');assert.equal(row.children[4]!.textContent,'7.3');assert.equal(row.children[5]!.textContent,'🔥');
  view.render({...model,metricTemplate:'{jcr_quartile}/{cas_major}'});assert.equal(doc.getElementById('rows')!.children[0],row);assert.equal(row.children[3]!.textContent,'Q1/1区');
  assert.equal(doc.getElementById('progress-meter')!.getAttribute('value'),'2');assert.equal(doc.getElementById('progress-meter')!.getAttribute('max'),'3');
  doc.getElementById('btn-fill-missing')!.fire('click');doc.getElementById('btn-update-all')!.fire('click');doc.getElementById('btn-cancel')!.fire('click');assert.deepEqual([filled,updated,stopped],[1,1,1]);
});

test('更新期间表格滚动位置不变，行与单元格节点复用', () => {
  const doc = new FakeDocument();
  for (const id of ['rows', 'config-status', 'progress', 'btn-reload', 'btn-update-all', 'btn-cancel']) doc.addElement(id);
  const scroller = doc.addElement('scroller');
  const view = mountJournalsWindow({ doc: doc.asDomDocument(), onReload() {}, onUpdateAll() {}, onCancel() {} });
  const built = (key: string, value: number) => summarizeJournal(key, [metric('jif', null, { value })]);
  const model = { entries: [built('A', 1), built('B', 2), built('C', 3)], statusLine: '', busy: true, progress: { completed: 0, total: 3 } };
  view.render(model);

  const rows = doc.getElementById('rows')!;
  const firstRow = rows.children[0]!;
  const firstCells = [...firstRow.children];
  scroller.scrollTop = 240;

  // 只有状态行变化：滚动位置与节点都不动。
  view.render({ ...model, statusLine: '正在更新 1/3 个期刊… 一个特别长的期刊名称', progress: { completed: 1, total: 3 } });
  assert.equal(scroller.scrollTop, 240, '进度更新不移动滚动条');
  assert.equal(rows.children[0], firstRow);
  assert.deepEqual(firstRow.children, firstCells, '行内单元格复用，不重建');

  // 某一行数据更新：仍复用同样的行与单元格节点，只改文本。
  view.render({ ...model, entries: [built('A', 9), model.entries[1]!, model.entries[2]!] });
  assert.equal(scroller.scrollTop, 240, '数据更新不移动滚动条');
  assert.equal(rows.children[0], firstRow);
  assert.deepEqual(firstRow.children, firstCells);
  assert.equal(firstCells[4]!.textContent, '9.0', '只改变化过的单元格文本');
});

test('每行有删除按钮，一键清除先弹二次确认', () => {
  const doc = new FakeDocument();
  for (const id of ['rows', 'config-status', 'progress', 'progress-meter', 'btn-fill-missing', 'btn-update-all', 'btn-clear-all', 'btn-cancel']) doc.addElement(id);
  const removed: string[] = [];
  const confirmed: string[] = [];
  let cleared = 0;
  let answer = false;
  const view = mountJournalsWindow({
    doc: doc.asDomDocument(),
    onReload() {},
    onUpdateAll() {},
    onCancel() {},
    onRemove: (entry) => removed.push(entry.journalKey),
    onClearAll: () => { cleared += 1; },
    confirm: (message) => { confirmed.push(message); return answer; },
  });
  const model = { entries: [summarizeJournal('A', [metric('jif', null, { value: 1 })]), summarizeJournal('B', [metric('jif', null, { value: 2 })])], statusLine: '', busy: false, progress: { completed: 0, total: 0 } };
  view.render(model);

  // 每行最后一列是删除按钮
  const firstRow = doc.getElementById('rows')!.children[0]!;
  const actionButtons = firstRow.children[7]!.findAll((node) => node.tag === 'button');
  assert.deepEqual(actionButtons.map((node) => node.textContent), ['加入 Top', '删除'], '操作列先「加入 Top」再「删除」');
  const removeButton = actionButtons[1];
  assert.ok(removeButton, '最后一行应是删除按钮');
  removeButton.fire('click');
  assert.deepEqual(removed, ['A'], '删除只针对被点的那一行');

  // 一键清除：先确认；选“取消”不执行
  const clearAll = doc.getElementById('btn-clear-all')!;
  clearAll.fire('click');
  assert.equal(confirmed.length, 1, '点击即弹出确认');
  assert.match(confirmed[0]!, /完全清除本地期刊的信息，以后需要重新查询/);
  assert.equal(cleared, 0, '取消时不执行清除');

  answer = true;
  clearAll.fire('click');
  assert.equal(cleared, 1, '确认后执行清除');
});

test('更新中禁用删除与一键清除，空列表时禁用一键清除', () => {
  const doc = new FakeDocument();
  for (const id of ['rows', 'config-status', 'progress', 'progress-meter', 'btn-fill-missing', 'btn-update-all', 'btn-clear-all', 'btn-cancel']) doc.addElement(id);
  const view = mountJournalsWindow({ doc: doc.asDomDocument(), onReload() {}, onUpdateAll() {}, onCancel() {}, onRemove() {}, onClearAll() {} });
  const entry = summarizeJournal('A', [metric('jif', null, { value: 1 })]);
  view.render({ entries: [entry], statusLine: '', busy: true, progress: { completed: 0, total: 1 } });
  const row = doc.getElementById('rows')!.children[0]!;
  assert.ok(row.children[7]!.findAll((node) => node.tag === 'button').every((node) => node.disabled), '更新中两个按钮都禁用');
  assert.equal(doc.getElementById('btn-clear-all')!.disabled, true);
  assert.equal(doc.getElementById('btn-cancel')!.disabled, false, '更新可停止');

  // 一键清除这类不可中断操作：进度照样显示，但「停止」不可点。
  view.render({ entries: [entry], statusLine: '正在清除 1/3 个期刊记录…', busy: true, cancellable: false, progress: { completed: 1, total: 3 } });
  assert.equal(doc.getElementById('btn-cancel')!.disabled, true, '清除中不能点停止');
  assert.equal(doc.getElementById('progress')!.textContent, '1/3');
  assert.equal(doc.getElementById('progress-meter')!.getAttribute('value'), '1');

  view.render({ entries: [], statusLine: '', busy: false, progress: { completed: 0, total: 0 } });
  assert.equal(doc.getElementById('btn-clear-all')!.disabled, true, '没有期刊时不能清空');
});
