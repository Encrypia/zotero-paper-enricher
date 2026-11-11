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

test('输入不存在的国家也有下拉选项，回车一定有反应',async()=>{
 const {dispose,save,countryInput,suggest,options,type,doc}=mount('country',[{originalKey:'',institutionName:'',countryCode:'',countryName:'',rorId:''}]);
 type(0,'Atlantis');
 assert.equal(suggest(0).hidden,false,'不匹配时也要弹出下拉');
 const custom=options(0).find(option=>option.getAttribute('data-custom')==='true')!;
 assert.ok(custom,'应提供「使用自定义名称」选项');
 assert.match(custom.textContent??'',/Atlantis/);
 countryInput(0).fire('keydown',{key:'Enter'});
 assert.equal(countryInput(0).value,'Atlantis','回车后输入框保留自定义名称');
 assert.match(doc.getElementById('status')!.textContent??'',/自定义国家名称/,'状态行给出反馈');
 const saved=await save();
 assert.deepEqual([saved?.[0]!.countryCode,saved?.[0]!.countryName],['','Atlantis']);
 dispose();
});

test('下拉里没有的国家照旧可自由输入，存成自定义名称且能再改',async()=>{
 const {dispose,save,countryInput,type,row,addRow}=mount('country',[]);
 addRow();
 type(0,'Atlantis');
 countryInput(0).fire('blur');
 assert.equal(countryInput(0).value,'Atlantis','自定义名称留在输入框');
 let saved=await save();
 assert.deepEqual([saved?.[0]!.countryCode,saved?.[0]!.countryName],['','Atlantis']);

 type(0,'德');
 const option=row(0).findAll(element=>element.getAttribute('data-code')==='DE')[0]!;
 option.fire('mousedown');
 saved=await save();
 assert.deepEqual([saved?.[0]!.countryCode,saved?.[0]!.countryName],['DE','']);
 dispose();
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
