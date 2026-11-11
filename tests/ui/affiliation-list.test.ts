import test from 'node:test';import assert from 'node:assert/strict';
import {mountAffiliationList} from '../../src/ui/dom/affiliation-list.js';
import {resolveCountryText,searchCountries} from '../../src/ui/country-options.js';
import {FakeDocument} from './helpers/fake-dom.js';
import type {AffiliationListRow} from '../../src/app/adapters/manual-affiliation-list.js';

function mount(kind:'country'|'institution',rows:AffiliationListRow[]){
 const doc=new FakeDocument();
 for(const id of ['title','heading','head','rows','save','add','status','close'])doc.addElement(id);
 const state:{saved:AffiliationListRow[]|null}={saved:null};
 const dispose=mountAffiliationList(doc.asDomDocument(),{title:'Parent',kind,rows,save:async input=>{state.saved=input.map(row=>({...row}));return{ok:true,message:'saved'}},cancel:()=>{}});
 const table=()=>doc.getElementById('rows')!;
 const row=(index:number)=>table().children[index]!;
 const textInputs=(index:number)=>row(index).findAll(element=>element.tag==='input'&&element.getAttribute('type')==='text');
 const countryInput=(index:number)=>textInputs(index).find(element=>(element.getAttribute('aria-label')??'').startsWith('国家'))!;
 const suggest=(index:number)=>row(index).findAll(element=>element.className==='country-suggest')[0]!;
 const options=(index:number)=>suggest(index).children;
 const type=(index:number,text:string)=>{const input=countryInput(index);input.value=text;input.fire('input');return input};
 const save=async()=>{doc.getElementById('save')!.fire('click');await new Promise(resolve=>setTimeout(resolve,0));return state.saved};
 const addRow=()=>doc.getElementById('add')!.fire('click');
 return {doc,dispose,save,row,textInputs,countryInput,suggest,options,type,table,addRow};
}

test('输入中文名即可搜索：输入「德」出现德国，点一下即选中',async()=>{
 const {dispose,save,countryInput,suggest,options,type,row}=mount('country',[{originalKey:'',institutionName:'',countryCode:'',countryName:'',rorId:''}]);
 const input=type(0,'德');
 assert.equal(suggest(0).hidden,false,'输入后应弹出候选');
 const labels=options(0).map(option=>option.textContent);
 assert.ok(labels.includes('德国（DE）'),`候选里应有德国：${labels.join('、')}`);
 const germany=options(0).find(option=>option.getAttribute('data-code')==='DE')!;
 germany.fire('mousedown');
 assert.equal(input.value,'德国（DE）','选中后输入框留下规范写法');
 assert.equal(suggest(0).hidden,true,'选中后收起候选');
 assert.equal(row(0).children.length,3,'只剩编号/国家/操作三列');
 const saved=await save();
 assert.deepEqual([saved?.[0]!.countryCode,saved?.[0]!.countryName],['DE','']);
 assert.equal(countryInput(0).value,'德国（DE）');
 dispose();
});

test('也能按两位代码和英文名搜索，回车即选中第一项',async()=>{
 assert.deepEqual(searchCountries('DE').slice(0,1).map(option=>option.code),['DE']);
 assert.deepEqual(searchCountries('germ').slice(0,1).map(option=>option.code),['DE']);
 const {dispose,save,countryInput,suggest,type,row}=mount('country',[{originalKey:'',institutionName:'',countryCode:'',countryName:'',rorId:''}]);
 type(0,'germ');
 assert.equal(suggest(0).hidden,false);
 countryInput(0).fire('keydown',{key:'Enter'});
 assert.equal(countryInput(0).value,'德国（DE）');
 assert.deepEqual([row(0).children.length,countryInput(0).value],[3,'德国（DE）']);
 const saved=await save();
 assert.equal(saved?.[0]!.countryCode,'DE');
 dispose();
});

test('空输入展开全部国家，高度限制在约 9 行',()=>{
 const {dispose,countryInput,suggest,options,row}=mount('country',[{originalKey:'',institutionName:'',countryCode:'',countryName:'',rorId:''}]);
 countryInput(0).fire('focus');
 assert.equal(suggest(0).hidden,false,'聚焦就展开');
 const all=options(0);
 assert.ok(all.length>200,`应列出全部国家，实际 ${all.length}`);
 assert.ok(all.some(option=>option.getAttribute('data-code')==='DE'));
 assert.ok(all.some(option=>option.getAttribute('data-code')==='ZW'),'不常用的国家也在列表里');
 // 全部列出时不高亮任何一项，直接回车就选第一个。
 countryInput(0).fire('keydown',{key:'Enter'});
 assert.match(countryInput(0).value??'',/（[A-Z]{2}）$/,'回车选中第一个国家');
 assert.equal(row(0).children.length,3);
 dispose();
});

test('无匹配时不再保存自定义名称：新建行被清空',async()=>{
 const {dispose,save,countryInput,suggest,options,type,doc,addRow}=mount('country',[]);
 addRow();
 type(0,'Atlantis');
 assert.equal(suggest(0).hidden,false,'不匹配时也要给提示');
 assert.equal(options(0).length,1,'只有一行提示');
 assert.equal(options(0)[0]!.className,'country-empty');
 assert.equal(options(0)[0]!.getAttribute('data-custom'),null,'不再提供自定义项');
 countryInput(0).fire('keydown',{key:'Enter'});
 assert.equal(countryInput(0).value,'','新建行无匹配时被清空');
 assert.match(doc.getElementById('status')!.textContent??'',/已清空/);
 const saved=await save();
 assert.deepEqual([saved?.[0]!.countryCode,saved?.[0]!.countryName],['',''],'清空后不再带任何国家值');
 dispose();
});

test('无匹配时已有值的行恢复原值',async()=>{
 const {dispose,save,countryInput,type,doc}=mount('country',[{originalKey:'DE',institutionName:'',countryCode:'DE',countryName:'',rorId:''}]);
 type(0,'Atlantis');
 countryInput(0).fire('keydown',{key:'Enter'});
 assert.equal(countryInput(0).value,'德国（DE）','恢复原值');
 assert.match(doc.getElementById('status')!.textContent??'',/已恢复原值/);
 const saved=await save();
 assert.equal(saved?.[0]!.countryCode,'DE');
 dispose();
});

test('失焦时自动取第一个匹配项',async()=>{
 const m=mount('country',[]);
 m.addRow();
 m.type(0,'germ');
 m.countryInput(0).fire('blur');
 assert.equal(m.countryInput(0).value,'德国（DE）','失焦取第一个匹配');
 const saved=await m.save();
 assert.equal(saved?.[0]!.countryCode,'DE');
 m.dispose();
});

test('已有代码打开时输入框显示规范名，不会一进来就弹候选',()=>{
 const {dispose,countryInput,suggest}=mount('country',[{originalKey:'DE',institutionName:'',countryCode:'DE',countryName:'',rorId:''}]);
 assert.equal(countryInput(0).value,'德国（DE）');
 assert.equal(suggest(0).hidden,true);
 dispose();
});

test('方向键在候选间移动，Esc 取消并恢复原值',async()=>{
 const {dispose,countryInput,options,type}=mount('country',[{originalKey:'DE',institutionName:'',countryCode:'DE',countryName:'',rorId:''}]);
 type(0,'国');
 const count=options(0).length;
 assert.ok(count>1,`「国」应匹配多个国家：${count}`);
 countryInput(0).fire('keydown',{key:'ArrowDown'});
 const activeIndex=options(0).findIndex(option=>option.className.includes('active'));
 assert.ok(activeIndex>=1,'方向键应下移选中项');
 countryInput(0).fire('keydown',{key:'Escape'});
 assert.equal(countryInput(0).value,'德国（DE）','Esc 恢复原值');
 countryInput(0).fire('blur');
 assert.equal(countryInput(0).value,'德国（DE）');
 dispose();
});

test('机构列表的国家同样可搜索，机构名称与 ROR 仍是文本框',()=>{
 const {dispose,countryInput,suggest,options,type,textInputs}=mount('institution',[{originalKey:'0',institutionName:'某大学',countryCode:'',countryName:'',rorId:'https://ror.org/012345678'}]);
 const inputs=textInputs(0);
 assert.equal(inputs.length,3,'机构名称、国家、ROR');
 assert.equal(inputs[1]!.value,'');
 type(0,'日');
 assert.equal(suggest(0).hidden,false);
 assert.ok(options(0).some(option=>option.getAttribute('data-code')==='JP'),'应能搜到日本');
 assert.equal(countryInput(0),inputs[1]);
 dispose();
});

test('输入文字归一化：中文名、英文名、代码都落到代码，其它当自定义名称',()=>{
 assert.deepEqual(resolveCountryText('德国'),{code:'DE',name:''});
 assert.deepEqual(resolveCountryText('德国（DE）'),{code:'DE',name:''});
 assert.deepEqual(resolveCountryText('de'),{code:'DE',name:''});
 assert.deepEqual(resolveCountryText('Germany'),{code:'DE',name:''});
 assert.deepEqual(resolveCountryText('Atlantis'),{code:'',name:'Atlantis'});
 assert.deepEqual(resolveCountryText('   '),{code:'',name:''});
 const codes=searchCountries('a',8).map(option=>option.code);
 assert.equal(new Set(codes).size,codes.length,'候选里不应有重复代码');
});
