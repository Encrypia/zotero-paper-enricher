import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { addMainWindow, createFakeZotero } from './helpers/fake-runtime.js';
import type { UiPreferenceStore } from '../../src/ui/settings-state.js';
import type { JournalMaintenance } from '../../src/app/journal-maintenance.js';
import { metric } from '../ui/helpers.js';

it('实际Top保存接线：新增到期刊目录、重复保存去重、删除后不自动恢复、再次保存可补回',async()=>{
 const zotero=createFakeZotero();const first=addMainWindow(zotero);let app=createPaperEnricherApp({zotero,disabledModules:['agent']});await app.start();
 try{
  await app.ui.openWindow({id:'top-registration',label:'Top',window:'topJournals',contexts:['item'],order:0,scopeFrom:'context',description:'Top'},first,'item',false);
  const args=first.openDialogs.at(-1)!.args as {preferenceStore:UiPreferenceStore;applyTopList():Promise<{added:number;updated:number}>;journalMaintenance:JournalMaintenance};
  const old=await args.preferenceStore.read();await args.preferenceStore.write({...old,topJournalList:['Registration Journal','registration journal']});
  assert.equal((await app.journalCatalog.list()).length,0,'仅偏好写入或读取目录不会重建已删除条目');
  assert.equal((await args.applyTopList()).added,1);
  let rows=await app.journalCatalog.list();assert.equal(rows.length,1);assert.equal(rows[0]!.title,'Registration Journal');assert.equal(rows[0]!.top,true);assert.equal(rows[0]!.impactFactor,null);assert.equal(rows[0]!.quartile,null);
  assert.equal((await args.applyTopList()).updated,0);assert.equal((await app.journalCatalog.list()).length,1);
  await args.journalMaintenance.remove(rows[0]!.journalKey);assert.equal((await app.journalCatalog.list()).length,0);
  await args.preferenceStore.write({...await args.preferenceStore.read(),batchSize:7});assert.equal((await app.journalCatalog.list()).length,0,'保存其他设置不恢复期刊');
  assert.equal((await args.applyTopList()).added,1);rows=await app.journalCatalog.list();assert.equal(rows.length,1);
  await args.preferenceStore.write({...await args.preferenceStore.read(),topJournalList:[]});await args.applyTopList();rows=await app.journalCatalog.list();assert.equal(rows.length,1);assert.equal(rows[0]!.top,false,'取消Top不删除期刊，也不遗留旧Top标记');
  await args.preferenceStore.write({...await args.preferenceStore.read(),topJournalList:['Registration Journal']});await args.applyTopList();assert.equal((await app.journalCatalog.list())[0]!.top,true);
  await app.stop();app=createPaperEnricherApp({zotero,disabledModules:['agent']});await app.start();assert.equal((await app.journalCatalog.list()).length,1);assert.equal((await app.journalCatalog.list())[0]!.top,true);
  assert.equal(zotero.httpCalls.length,0);
 }finally{await app.stop();}
});

it('已有期刊和别名复用同一ISSN记录，保存Top保留已有IF和分区',async()=>{
 const zotero=createFakeZotero();const first=addMainWindow(zotero);const app=createPaperEnricherApp({zotero,disabledModules:['agent']});await app.start();
 try{
  const journal={title:'Existing Journal',issn:'1234-5679',issnL:null,aliases:['Existing Alias']};
  const ctx=app.createJobContext('existing-top',new AbortController().signal);
  await app.services.storage.writeMetrics({journalKey:journal.issn,journal,metrics:[metric('jif',null,{journal,value:9.8,topJournal:false}),metric('jcr_quartile','Q1',{journal,topJournal:false})],schemaVersion:'1.3.3'},ctx);
  await app.ui.openWindow({id:'top-existing',label:'Top',window:'topJournals',contexts:['item'],order:0,scopeFrom:'context',description:'Top'},first,'item',false);
  const args=first.openDialogs.at(-1)!.args as {preferenceStore:UiPreferenceStore;applyTopList():Promise<{added:number}>};
  await args.preferenceStore.write({...await args.preferenceStore.read(),topJournalList:['Existing Alias',' existing   journal ','New Journal']});
  assert.equal((await args.applyTopList()).added,1);const rows=await app.journalCatalog.list();assert.equal(rows.length,2);
  const existing=rows.find(r=>r.issn===journal.issn)!;assert.equal(existing.impactFactor,9.8);assert.equal(existing.quartile,'Q1');assert.equal(existing.top,true);
 }finally{await app.stop();}
});
