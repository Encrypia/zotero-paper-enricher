import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeDocument } from '../ui/helpers/fake-dom.js';
import { metric } from '../ui/helpers.js';
import { summarizeJournal } from '../../src/ui/journal-catalog.js';
import { createMockServices, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import { createJournalIdentity } from '../../src/contracts/identity.js';
import type { JournalMetric } from '../../src/contracts/metrics.js';

test('期刊补缺跳过完整刊、不覆盖已有 IF；全部更新刷新两刊，保留完成进度', async () => {
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');const doc=new FakeDocument();
  for(const id of ['rows','config-status','progress','progress-meter','btn-fill-missing','btn-update-all','btn-cancel'])doc.addElement(id);
  const mock=createMockServices(),p=fixtureProvenance();
  const journals=['Complete','Partial'].map(title=>createJournalIdentity({title}));
  const rows=new Map<string,JournalMetric[]>();
  const full=(title:string,value:number)=>[metric('jif',null,{journal:journals.find(j=>j.title===title)!,value,topJournal:false}),metric('cas_major','1区',{topJournal:false}),metric('cas_minor','2区',{topJournal:false}),metric('jcr_quartile','Q1',{topJournal:false})];
  rows.set('Complete',full('Complete',7.3));rows.set('Partial',[full('Partial',4.2)[0]!]);
  const calls:Array<{title:string|null;force:boolean|undefined;systems:unknown}>=[];
  mock.services.metrics.lookupJournal=async(journal,_years,_ctx,request)=>{calls.push({title:journal.title,force:request?.forceRefresh,systems:request?.systems});return succeeded(full(journal.title!,99),p);};
  mock.services.storage.writeMetrics=async payload=>{rows.set(payload.journalKey,[...payload.metrics]);return succeeded({status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null},p);};
  const catalog={list:async()=>[...rows].map(([key,metrics])=>summarizeJournal(key,metrics,journals.find(j=>j.title===key))),read:async(journal:typeof journals[number])=>({journalKey:journal.title!,journal,metrics:rows.get(journal.title!)!,schemaVersion:'test'})};
  Object.defineProperty(globalThis,'window',{configurable:true,value:{document:doc.asDomDocument(),arguments:[{services:mock.services,catalog}],addEventListener(){}}});
  const wait=async(done:()=>boolean)=>{for(let i=0;i<100&&!done();i++)await new Promise(r=>setTimeout(r,10));assert.ok(done());};
  try{
    await import('../../src/app/windows/journals.js');await wait(()=>doc.getElementById('rows')!.children.length===2);
    doc.getElementById('btn-fill-missing')!.fire('click');await wait(()=>doc.getElementById('progress')!.textContent==='1/1'&&doc.getElementById('btn-cancel')!.disabled);
    assert.equal(calls.length,1);assert.equal(calls[0]!.title,'Partial');assert.equal(calls[0]!.force,false);assert.ok(!(calls[0]!.systems as string[]).includes('jif'));
    assert.equal(rows.get('Partial')!.find(m=>m.system==='jif')!.value,4.2);
    doc.getElementById('btn-update-all')!.fire('click');await wait(()=>doc.getElementById('progress')!.textContent==='2/2'&&doc.getElementById('btn-cancel')!.disabled);
    assert.deepEqual(calls.slice(1).map(c=>c.force),[true,true]);assert.equal(rows.get('Partial')!.find(m=>m.system==='jif')!.value,99);
    assert.equal(doc.getElementById('progress-meter')!.getAttribute('value'),'2');assert.equal(doc.getElementById('progress-meter')!.getAttribute('max'),'2');
  }finally{if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window');}
});
