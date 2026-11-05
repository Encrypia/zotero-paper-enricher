import test from 'node:test';import assert from 'node:assert/strict';
import {mountAffiliationList} from '../../src/ui/dom/affiliation-list.js';import {FakeDocument} from './helpers/fake-dom.js';import type {AffiliationListRow} from '../../src/app/adapters/manual-affiliation-list.js';
test('国家列表可编辑、添加和删除，只有保存才提交',async()=>{
 const doc=new FakeDocument();for(const id of ['title','heading','head','rows','save','add','status','close'])doc.addElement(id);let saved:AffiliationListRow[]|null=null;
 const dispose=mountAffiliationList(doc.asDomDocument(),{title:'Parent',kind:'country',rows:[{originalKey:'DE',institutionName:'',countryCode:'DE',countryName:'',rorId:''}],save:async rows=>{saved=rows;return{ok:true,message:'saved'}},cancel:()=>{}});
 const input=doc.getElementById('rows')!.children[0]!.children[1]!.children[0]!;input.value='us';input.fire('input');assert.equal(saved,null);doc.getElementById('add')!.fire('click');assert.equal(doc.getElementById('rows')!.children.length,2);doc.getElementById('rows')!.children[1]!.buttonByText('删除')!.fire('click');doc.getElementById('save')!.fire('click');await new Promise(r=>setTimeout(r,0));assert.equal((saved as AffiliationListRow[]|null)?.[0]!.countryCode,'US');dispose();
});
