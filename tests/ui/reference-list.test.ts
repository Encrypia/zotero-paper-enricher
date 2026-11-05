import test from 'node:test';import assert from 'node:assert/strict';
import {mountReferenceList} from '../../src/ui/dom/reference-list.js';import type {ReferenceOrderEditor} from '../../src/app/adapters/manual-reference-order.js';
import {FakeDocument} from './helpers/fake-dom.js';import type {DomWindow} from '../../src/ui/dom/dom-types.js';
const tick=()=>new Promise(r=>setTimeout(r,0));
function setup(patch:Partial<ReferenceOrderEditor>={}){
 const doc=new FakeDocument();for(const id of ['rows','status','select-all','fill','stop','confirm','add-empty','mark-confirmed','title','window-kind','open-pdf','order-heading','cancel','prev','next','page','progress','bar','field-title','field-journal','field-year','sort-mode'])doc.addElement(id);
 for(const field of ['title','journal','year'])doc.getElementById('field-'+field)!.checked=true;
 const calls:Array<{doi:string;fields:string[]}>=[],saved:boolean[]=[];
 const args:ReferenceOrderEditor={title:'Parent title',direction:'references',sorting:true,confirmed:true,draft:{slots:['10.1000/a',null],unplaced:['10.1000/b']},loadMetadata:async()=>({title:'Cached title',journal:'Cached Journal',year:2000}),fillMetadata:async(doi,fields)=>{calls.push({doi,fields});return{title:'Cached title',journal:'Cached Journal',year:2024}},save:async(_draft,confirmed)=>{saved.push(confirmed!);return{ok:true,message:'saved'}},openPdf:async()=>{},openDoi:()=>{},cancel:()=>{},...patch};
 const dispose=mountReferenceList(doc.asDomDocument(),{}as DomWindow,args);return{doc,calls,saved,dispose,args,node:(id:string)=>doc.getElementById(id)!};
}
test('打开列表只载入缓存，勾选行和列后点击补全才查询',async()=>{
 const f=setup();await tick();assert.equal(f.calls.length,0);assert.equal(f.node('fill').disabled,true);
 const check=f.node('rows').children[0]!.children[0]!.children[0]!;check.checked=true;check.fire('change');assert.equal(f.calls.length,0);
 f.node('field-title').checked=false;f.node('field-journal').checked=false;f.node('fill').fire('click');await tick();assert.deepEqual(f.calls,[{doi:'10.1000/a',fields:['year']}]);assert.equal(f.node('rows').children[0]!.children[4]!.textContent,'2024');f.dispose();
});
test('参考文献可切换已确认到未确认，编号空位保留；被引不显示排序控件',async()=>{
 const f=setup();assert.equal(f.node('mark-confirmed').textContent,'√ 已确认');f.node('mark-confirmed').fire('click');assert.equal(f.node('mark-confirmed').textContent,'* 未确认');f.node('confirm').fire('click');await tick();assert.deepEqual(f.saved,[false]);assert.equal(f.args.draft.slots[1],null);f.dispose();
 const citing=setup({direction:'citations'});assert.equal(citing.node('mark-confirmed').hidden,true);assert.equal(citing.node('confirm').hidden,true);assert.equal(citing.node('rows').children[0]!.children[1]!.textContent,'1');assert.equal(citing.calls.length,0);citing.dispose();
});
test('停止补全立即传递取消，不继续后续DOI',async()=>{
 let calls=0;const f=setup({fillMetadata:async(_doi,_fields,signal)=>{calls++;return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}))}});
 f.node('select-all').checked=true;f.node('select-all').fire('change');f.node('fill').fire('click');assert.equal(calls,1);f.node('stop').fire('click');await tick();assert.equal(calls,1);assert.equal(f.node('status').textContent,'已停止');assert.equal(f.node('fill').disabled,false);f.dispose();
});

test('列表表头字段勾选按上次状态恢复，改动时保存选择',()=>{
 const selections:string[][]=[];const f=setup({fieldSelection:['year'],saveFieldSelection:fields=>selections.push(fields)});assert.equal(f.node('field-title').checked,false);assert.equal(f.node('field-year').checked,true);f.node('field-journal').checked=true;f.node('field-journal').fire('change');assert.deepEqual(selections,[['journal','year']]);assert.equal(f.calls.length,0);f.dispose();
});


test('文献列表默认隐藏空编号，点击排序才显示空位且不丢失已知DOI',()=>{
 const f=setup({sorting:false});assert.equal(f.node('rows').children.length,2);assert.equal(f.node('confirm').hidden,true);f.node('sort-mode').fire('click');assert.equal(f.node('rows').children.length,3);assert.equal(f.node('confirm').hidden,false);assert.equal(f.calls.length,0);assert.deepEqual(f.args.draft.slots,['10.1000/a',null]);f.dispose();
});
