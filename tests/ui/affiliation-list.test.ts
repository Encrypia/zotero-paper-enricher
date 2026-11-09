import test from 'node:test';import assert from 'node:assert/strict';
import {mountAffiliationList} from '../../src/ui/dom/affiliation-list.js';
import {CUSTOM_COUNTRY_SELECTION,commonCountryOptions,countryRowValue} from '../../src/ui/country-options.js';
import {FakeDocument} from './helpers/fake-dom.js';
import type {AffiliationListRow} from '../../src/app/adapters/manual-affiliation-list.js';

function mount(kind:'country'|'institution',rows:AffiliationListRow[]){
 const doc=new FakeDocument();
 for(const id of ['title','heading','head','rows','save','add','status','close'])doc.addElement(id);
 const state:{saved:AffiliationListRow[]|null}={saved:null};
 const dispose=mountAffiliationList(doc.asDomDocument(),{title:'Parent',kind,rows,save:async input=>{state.saved=input.map(row=>({...row}));return{ok:true,message:'saved'}},cancel:()=>{}});
 const table=()=>doc.getElementById('rows')!;
 const row=(index:number)=>table().children[index]!;
 const select=(index:number)=>row(index).findAll(element=>element.tag==='select')[0]!;
 const textInputs=(index:number)=>row(index).findAll(element=>element.tag==='input'&&element.getAttribute('type')==='text');
 const save=async()=>{doc.getElementById('save')!.fire('click');await new Promise(resolve=>setTimeout(resolve,0));return state.saved};
 return {doc,dispose,save,select,row,textInputs,table};
}

test('国家列表用下拉选择常见国家，显示名称跟着下拉更新',async()=>{
 const {dispose,save,select,row}=mount('country',[{originalKey:'DE',institutionName:'',countryCode:'DE',countryName:'',rorId:''}]);
 const options=select(0).findAll(element=>element.tag==='option');
 assert.ok(options.length>30,'下拉应包含常见国家');
 assert.ok(options.some(option=>option.value==='US'),'应能选到美国');
 assert.ok(options.some(option=>option.value==='CN'),'应能选到中国');
 assert.ok(options.some(option=>option.value===CUSTOM_COUNTRY_SELECTION),'应有自定义选项');
 assert.equal(select(0).value,'DE','当前值应被选中');
 select(0).value='US';select(0).fire('change');
 assert.equal(row(0).children[2]!.textContent,'美国（US）','显示名称跟着下拉走');
 const saved=await save();
 assert.equal(saved?.[0]!.countryCode,'US');
 assert.equal(saved?.[0]!.countryName,'');
 dispose();
});

test('自定义国家：保存后重新打开仍选中「自定义…」且名称可继续修改',async()=>{
 const first=mount('country',[]);
 first.doc.getElementById('add')!.fire('click');
 assert.equal(first.select(0).value,CUSTOM_COUNTRY_SELECTION,'新增行默认自定义，可直接输入');
 assert.equal(first.textInputs(0).length,1,'应出现名称输入框');
 const input=first.textInputs(0)[0]!;
 input.value='Atlantis';input.fire('input');
 const saved=await first.save();
 assert.equal(saved?.[0]!.countryName,'Atlantis');
 assert.equal(saved?.[0]!.countryCode,'');
 first.dispose();

 const second=mount('country',[{originalKey:'Atlantis',institutionName:'',countryCode:'',countryName:'Atlantis',rorId:''}]);
 assert.equal(second.select(0).value,CUSTOM_COUNTRY_SELECTION,'已有自定义名称应选中自定义项');
 const again=second.textInputs(0)[0]!;
 assert.equal(again.value,'Atlantis','名称要回填，能接着改');
 again.value='Atlantis Prime';again.fire('input');
 const resaved=await second.save();
 assert.equal(resaved?.[0]!.countryName,'Atlantis Prime','新建的国家必须还能修改');
 second.dispose();
});

test('自定义可以改成常见国家，常见国家也能改回自定义',async()=>{
 const {dispose,save,select,row,textInputs}=mount('country',[{originalKey:'Atlantis',institutionName:'',countryCode:'',countryName:'Atlantis',rorId:''}]);
 select(0).value='JP';select(0).fire('change');
 assert.equal(textInputs(0).length,0,'选代码后不需要名称输入框');
 let saved=await save();
 assert.deepEqual([saved?.[0]!.countryCode,saved?.[0]!.countryName],['JP','']);

 select(0).value=CUSTOM_COUNTRY_SELECTION;select(0).fire('change');
 const input=textInputs(0)[0]!;
 input.value='Nippon';input.fire('input');
 saved=await save();
 assert.deepEqual([saved?.[0]!.countryCode,saved?.[0]!.countryName],['','Nippon']);
 assert.equal(row(0).children[2]!.textContent,'Nippon');
 dispose();
});

test('历史数据里的非常见代码不会被下拉吞掉，也能改成未指定',async()=>{
 const {dispose,save,select,row}=mount('country',[{originalKey:'LT',institutionName:'',countryCode:'LT',countryName:'',rorId:''}]);
 const options=select(0).findAll(element=>element.tag==='option').map(option=>option.value);
 assert.ok(options.includes('LT'),'非常见代码要有自己的选项');
 assert.equal(select(0).value,'LT');
 assert.equal(row(0).children[2]!.textContent,'立陶宛（LT）');
 select(0).value='';select(0).fire('change');
 const saved=await save();
 assert.deepEqual([saved?.[0]!.countryCode,saved?.[0]!.countryName],['','']);
 dispose();
});

test('机构列表的国家同样用下拉，机构名称与 ROR 仍是文本框',async()=>{
 const {dispose,select,textInputs}=mount('institution',[{originalKey:'0',institutionName:'某大学',countryCode:'DE',countryName:'',rorId:'https://ror.org/012345678'}]);
 assert.equal(select(0).value,'DE');
 const inputs=textInputs(0);
 assert.equal(inputs.length,2,'机构名称与 ROR');
 assert.equal(inputs[0]!.value,'某大学');
 assert.equal(inputs[1]!.value,'https://ror.org/012345678');
 dispose();
});

test('三个国家状态互斥：代码 / 自定义 / 未指定',()=>{
 assert.deepEqual(countryRowValue('de',null),{code:'DE',name:'',selection:'DE',label:'德国（DE）'});
 assert.deepEqual(countryRowValue('','Atlantis'),{code:'',name:'Atlantis',selection:CUSTOM_COUNTRY_SELECTION,label:'Atlantis'});
 assert.deepEqual(countryRowValue('',''),{code:'',name:'',selection:'',label:'未知'});
 // 用户刚选「自定义…」还没输入时，也要保持自定义态
 assert.equal(countryRowValue('','',true).selection,CUSTOM_COUNTRY_SELECTION);
 assert.ok(commonCountryOptions().every(option=>/^[A-Z]{2}$/.test(option.code)));
});
