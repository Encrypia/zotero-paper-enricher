import test from 'node:test';import assert from 'node:assert/strict';
import {createManualAffiliationList,type AffiliationListEditor} from '../../src/app/adapters/manual-affiliation-list.js';
import {setup} from '../modules/storage/helpers.js';import type {RuntimeZotero} from '../../src/app/runtime.js';import {createProvenance} from '../../src/contracts/provenance.js';
async function fixture(){const f=setup(),item={libraryId:1,itemKey:'ITEM0001'};await f.storage.affiliations!.writeAffiliation(item,{institutions:[{institutionName:'Original University',countryCode:'DE',countryName:'Germany',rorId:'https://ror.org/012345678',rawText:'Original University, Germany',isCorresponding:true,provenance:createProvenance({provider:'crossref',fetchedAt:f.ctx.now()})}],countries:['DE'],evidence:[],manualEdited:false},f.ctx);return{...f,item}}
async function until(check:()=>boolean){for(let i=0;i<100&&!check();i++)await new Promise(r=>setTimeout(r,0));assert.ok(check())}
test('机构列表可编辑名称，国家与其他机构属性保持，保存有历史与手动保护',async()=>{
 const f=await fixture();let editor:AffiliationListEditor|undefined;const pending=createManualAffiliationList(f.storage,{}as RuntimeZotero,args=>{editor=args;return{close(){}}})(f.item,'institution',f.ctx);await until(()=>!!editor);
 const row={...editor!.rows[0]!,institutionName:'Edited University'};assert.equal((await editor!.save([row])).ok,true);await pending;
 const saved=(await f.storage.affiliations!.readAffiliation(f.item,f.ctx)).value!;assert.equal(saved.institutions[0]!.institutionName,'Edited University');assert.equal(saved.institutions[0]!.isCorresponding,true);assert.deepEqual(saved.countries,['DE']);assert.equal(saved.manualEdited,true);
 await f.storage.affiliations!.writeAffiliation(f.item,{...saved,institutions:[],countries:['US'],manualEdited:false},f.ctx);assert.deepEqual((await f.storage.affiliations!.readAffiliation(f.item,f.ctx)).value!.countries,['DE']);
 const history=(await Promise.all((await f.backend.listHistoryScopes()).map(scope=>f.backend.listHistory(scope)))).flat();const entry=history.filter(row=>row.action==='write_affiliation').at(-1)!;assert.ok(entry.undoToken);await f.storage.undo(entry.undoToken!,f.ctx);assert.equal((await f.storage.affiliations!.readAffiliation(f.item,f.ctx)).value!.institutions[0]!.institutionName,'Original University');
});
test('国家修改更新对应机构国家而不删除机构，删除国家可留空',async()=>{
 const f=await fixture();let editor:AffiliationListEditor|undefined;const open=createManualAffiliationList(f.storage,{}as RuntimeZotero,args=>{editor=args;return{close(){}}});let pending=open(f.item,'country',f.ctx);await until(()=>!!editor);
 assert.equal((await editor!.save([{...editor!.rows[0]!,countryCode:'US',countryName:''}])).ok,true);await pending;
 let saved=(await f.storage.affiliations!.readAffiliation(f.item,f.ctx)).value!;assert.deepEqual(saved.countries,['US']);assert.equal(saved.institutions[0]!.countryCode,'US');assert.equal(saved.institutions[0]!.institutionName,'Original University');
 editor=undefined;pending=open(f.item,'country',f.ctx);await until(()=>!!editor);assert.equal((await editor!.save([])).ok,true);await pending;saved=(await f.storage.affiliations!.readAffiliation(f.item,f.ctx)).value!;assert.deepEqual(saved.countries,[]);assert.equal(saved.institutions.length,1);assert.equal(saved.institutions[0]!.countryCode,null);
});
test('后台更新拒绝旧草稿，关闭不写入',async()=>{
 const f=await fixture();let editor:AffiliationListEditor|undefined;const pending=createManualAffiliationList(f.storage,{}as RuntimeZotero,args=>{editor=args;return{close(){}}})(f.item,'institution',f.ctx);await until(()=>!!editor);
 const before=(await f.storage.affiliations!.readAffiliation(f.item,f.ctx)).value!;await f.storage.affiliations!.writeAffiliation(f.item,{...before,countries:['LT'],manualEdited:true},f.ctx);
 const saved=await editor!.save(editor!.rows);assert.equal(saved.ok,false);assert.match(saved.message,/后台变化/);editor!.cancel();await pending;assert.deepEqual((await f.storage.affiliations!.readAffiliation(f.item,f.ctx)).value!.countries,['LT']);
});
test('自定义国家名不再保存：保存时被剔除，机构国家清空',async()=>{
  const f=setup(),item={libraryId:1,itemKey:'ITEM0001'};
  const provenance=createProvenance({provider:'crossref',fetchedAt:f.ctx.now()});
  await f.storage.affiliations!.writeAffiliation(item,{institutions:[{institutionName:'Atlantis University',countryCode:null,countryName:'Atlantis',rorId:null,rawText:'Atlantis University, Atlantis',isCorresponding:null,provenance}],countries:['Atlantis'],evidence:[],manualEdited:false},f.ctx);
  let editor:AffiliationListEditor|undefined;const open=createManualAffiliationList(f.storage,{}as RuntimeZotero,args=>{editor=args;return{close(){}}});
  const pending=open(item,'country',f.ctx);await until(()=>!!editor);
  // 旧数据里的自定义名称仍然能读出来，但保存时只认两位代码。
  assert.deepEqual(editor!.rows.map(row=>[row.originalKey,row.countryCode,row.countryName]),[['Atlantis','','Atlantis']]);
  assert.equal((await editor!.save([{originalKey:'Atlantis',institutionName:'',countryCode:'US',countryName:'',rorId:''}])).ok,true);
  await pending;
  let saved=(await f.storage.affiliations!.readAffiliation(item,f.ctx)).value!;
  assert.deepEqual(saved.countries,['US']);
  assert.equal(saved.institutions[0]!.countryCode,'US');
  assert.equal(saved.institutions[0]!.countryName,null);

  // 再保存一次：国家代码被清空 → 该条目被丢弃，机构的国家字段也被清空。
  editor=undefined;const pending2=open(item,'country',f.ctx);await until(()=>!!editor);
  assert.equal((await editor!.save([{originalKey:'US',institutionName:'',countryCode:'',countryName:'America',rorId:''}])).ok,true);
  await pending2;
  saved=(await f.storage.affiliations!.readAffiliation(item,f.ctx)).value!;
  assert.deepEqual(saved.countries,[],'没有代码的国家行不再保存');
  assert.equal(saved.institutions[0]!.countryCode,null);
  assert.equal(saved.institutions[0]!.countryName,null,'机构的自定义国家名也被清空');
});
