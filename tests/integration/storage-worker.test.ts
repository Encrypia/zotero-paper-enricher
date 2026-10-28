import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createZoteroFileBackend } from '../../src/app/adapters/file-backend.js';
import type { StorageWorker, StorageReply } from '../../src/app/adapters/storage-worker-client.js';
import type { StoredRecordEnvelope } from '../../src/modules/storage/index.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { setup as storageSetup } from '../modules/storage/helpers.js';
import { createStubProvider, createFakeHttp, settingsStore, edgeFor, otherIdentity, emptyPage } from '../modules/citations/helpers.js';
import { createCitationsService } from '../../src/modules/citations/service.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { createMockServices, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { metric } from '../ui/helpers.js';
import { createWorkAffiliation } from '../../src/contracts/affiliation.js';
import {createBackendMetricsStore} from '../../src/app/adapters/optional-stores.js';

async function fixture(existingDirectory?: string) {
  const directory = existingDirectory ?? await mkdtemp(join(tmpdir(), 'paper-enricher-worker-'));
  const thread = new Worker(new URL('./helpers/storage-worker-host.js', import.meta.url));
  const messages: Array<{method:string;args:unknown[]}> = [];
  const worker: StorageWorker = {
    onmessage:null,onerror:null,
    postMessage(message) { messages.push(message as {method:string;args:unknown[]}); thread.postMessage(message); },
    terminate() { void thread.terminate(); },
  };
  thread.on('message',(data:StorageReply)=>worker.onmessage?.({data}));
  thread.on('error',error=>worker.onerror?.({message:error.message}));
  const backend = createZoteroFileBackend(createFakeZotero(), { directory, workerFactory:()=>worker });
  return {directory,thread,worker,backend,messages,async cleanup(){await backend.close?.().catch(()=>{});await thread.terminate();await rm(directory,{recursive:true,force:true});}};
}
const record=(key:string):StoredRecordEnvelope=>({kind:'provenance',key,payload:{key},schemaVersion:'1.0.0',updatedAt:'2026-10-27T00:00:00Z'});

test('真实工作线程：32MiB整库解析、比较和落盘不经过主线程JSON处理，小写入只发送变更',async()=>{
  const f=await fixture();
  try{
    const large={kind:'citations',key:'large',payload:{data:'x'.repeat(32*1024*1024)},schemaVersion:'1.0.0',updatedAt:'2026-10-27T00:00:00Z'};
    await writeFile(join(f.directory,'store.json'),JSON.stringify({schemaVersion:null,records:{'citations\u0000large':large},history:{},undo:{}}));
    let beats=0;const timer=setInterval(()=>beats++,5);
    const stringify=JSON.stringify;
    JSON.stringify=((value:unknown,...rest:unknown[])=>{
      if(value&&typeof value==='object'&&('records' in value||'data' in value))throw Error('large JSON processed on main thread');
      return Reflect.apply(stringify,JSON,[value,...rest]);
    }) as typeof JSON.stringify;
    try{
      await f.backend.putRecord(record('small'));
      assert.equal(await f.backend.recordPayloadMatches?.('provenance','small',{key:'small'}),true);
      assert.equal(await f.backend.canSnapshotRecord?.('citations','large',{},65536),false);
    }finally{JSON.stringify=stringify;clearInterval(timer);}
    assert.ok(beats>=3,`主线程心跳应持续，实际${beats}`);
    assert.ok(f.messages.every(message=>JSON.stringify(message).length<1000),'不传输整库');
    await f.backend.close?.();
    const stored=JSON.parse(await readFile(join(f.directory,'store.json'),'utf8'));
    assert.equal(stored.records['citations\u0000large'].payload.data.length,32*1024*1024);
    assert.ok(stored.records['provenance\u0000small']);
    assert.ok(JSON.parse(await readFile(join(f.directory,'store.json.bak'),'utf8')).records['citations\u0000large']);
  }finally{await f.cleanup();}
});

test('工作线程：并发串行、失败回滚、错误可恢复、指标修订和关闭等待',async()=>{
  const f=await fixture();
  try{
    await Promise.all(Array.from({length:5},(_,i)=>f.backend.putRecord(record(String(i)))));
    f.thread.postMessage({method:'__testFailNextWrite'});
    await assert.rejects(f.backend.putRecord({...record('failed'),kind:'metrics'}),/disk failure/);
    assert.equal(f.backend.metricsRevision,0);
    assert.equal(await f.backend.getRecord('metrics','failed'),null);
    await f.backend.putRecord({...record('success'),kind:'metrics'});
    assert.equal(f.backend.metricsRevision,1);
    const saved=f.backend.putRecord(record('last'));
    await f.backend.close?.();await saved;
    await assert.rejects(f.backend.getRecord('metrics','success'),/已关闭/);
    const data=JSON.parse(await readFile(join(f.directory,'store.json'),'utf8'));
    assert.equal(Object.keys(data.records).length,7);
    assert.ok(data.records['provenance\u0000last']);
  }finally{await f.cleanup();}
});

test('工作线程：主文件损坏时读取原有备份并安全写回兼容格式',async()=>{
  const f=await fixture();
  try{
    const original={schemaVersion:'1.0.0',records:{'provenance\u0000old':record('old')},history:{},undo:{}};
    await writeFile(join(f.directory,'store.json'),'{corrupt');
    await writeFile(join(f.directory,'store.json.bak'),JSON.stringify(original));
    assert.deepEqual(await f.backend.getRecord('provenance','old'),record('old'));
    await f.backend.putRecord(record('new'));
    await f.backend.close?.();
    const saved=JSON.parse(await readFile(join(f.directory,'store.json'),'utf8'));
    assert.equal(Object.keys(saved.records).length,2);
    assert.deepEqual(JSON.parse(await readFile(join(f.directory,'store.json.bak'),'utf8')),{...original,journalRevision:0});
  }finally{await f.cleanup();}
});

test('工作线程：线程错误拒绝等待者和后续调用，不以降级内存伪报保存成功',async()=>{
  const f=await fixture();
  try{
    const pending=f.backend.putRecord(record('unconfirmed'));
    f.worker.onerror?.({message:'simulated worker failure'});
    await assert.rejects(pending,/simulated worker failure/);
    await assert.rejects(f.backend.getRecord('provenance','unconfirmed'),/simulated worker failure/);
    assert.equal(f.messages.filter(message=>message.method==='putRecord').length,0);
  }finally{await f.cleanup();}
});

test('事务日志：未正常退出及主快照损坏后仍完整重放，重复读取不重复历史',async()=>{
  const first=await fixture();let second:Awaited<ReturnType<typeof fixture>>|null=null;
  try{
    for(let i=0;i<134;i++)await first.backend.putRecord(record(String(i)));
    const main=JSON.parse(await readFile(join(first.directory,'store.json'),'utf8'));
    assert.ok(main.journalRevision>=64 && main.journalRevision<=134);
    first.worker.onerror?.({message:'simulated crash'});await first.thread.terminate();
    await writeFile(join(first.directory,'store.json'),'{corrupt');
    second=await fixture(first.directory);
    assert.equal((await second.backend.listRecords()).length,134);
    assert.ok(await second.backend.getRecord('provenance','133'));
    await second.backend.close?.();
    assert.equal(Object.keys(JSON.parse(await readFile(join(first.directory,'store.json'),'utf8')).records).length,134);
  }finally{if(second)await second.cleanup();await first.cleanup();}
});

test('大引文续抓仅传摘要和新增页：已有期刊机构不查询、不丢失，停止快速返回并能续抓',async()=>{
  const f=await fixture();
  try{
    const fixture=storageSetup({backend:f.backend});
    fixture.storage.metrics=createBackendMetricsStore(f.backend);
    const ref={libraryId:1,itemKey:'ITEM0001'};
    const identity=(await fixture.identity.resolve(ref,fixture.ctx)).value!;
    const graph={identity,direction:'citations' as const,edges:Array.from({length:5000},(_,i)=>edgeFor(identity,'citations',otherIdentity('10.9000/old'+i),'stub')),counts:[{provider:'stub',count:5300,fetchedAt:fixture.ctx.now()}],coverage:[{provider:'stub',fetched:5000,cursor:'0',exhausted:false,truncatedReason:null}],schemaVersion:'1.3.4'};
    await writeFile(join(f.directory,'store.json'),JSON.stringify({schemaVersion:null,records:{['citations\u0000doi:'+identity.doi+'|citations']:{kind:'citations',key:'doi:'+identity.doi+'|citations',payload:graph,schemaVersion:'1.3.4',updatedAt:fixture.ctx.now()}},history:{},undo:{}}));
    const metrics=[metric('jif',null,{journal:identity.journal,value:5,topJournal:false}),...(['cas_major','cas_minor','jcr_quartile'] as const).map(system=>metric(system,'Q1',{journal:identity.journal,topJournal:false}))];
    await fixture.storage.writeMetrics({journalKey:identity.journal.issn!,journal:identity.journal,metrics,schemaVersion:'1.3.4'},fixture.ctx);
    const affiliation=createWorkAffiliation({institutions:[{institutionName:'Existing Institute',countryCode:'US',countryName:null,rorId:null,rawText:null,isCorresponding:null,provenance:fixtureProvenance()}],countries:['US']});
    await fixture.storage.affiliations!.writeAffiliation(ref,affiliation,fixture.ctx);
    let reached!:()=>void;const waiting=new Promise<void>(resolve=>reached=resolve);let stopOnce=true;
    const provider=createStubProvider({pages:async request=>{
      const n=Number(request.cursor??0);
      if(n===2&&stopOnce){stopOnce=false;reached();await new Promise<void>((_,reject)=>request.signal!.addEventListener('abort',()=>reject(Error('stopped')),{once:true}));}
      return {...emptyPage(),edges:Array.from({length:100},(_,i)=>edgeFor(identity,'citations',otherIdentity('10.9000/new'+(n*100+i)),'stub')),nextCursor:n<2?String(n+1):null,exhausted:n===2,reportedCount:5300};
    }});
    const citations=createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client,pageSize:100});
    const mock=createMockServices();const services={...mock.services,identity:fixture.identity,storage:fixture.storage,citations};
    let metricQueries=0;
    services.metrics.lookupJournal=async()=>{metricQueries++;throw Error('已有期刊不得重新查询')};
    services.affiliation.findAffiliation=async()=>{throw Error('已有机构国家不得重新查询')};
    const controller=createScanController({services,initialFields:{abstract:false,fulltext:false,metrics:true,affiliation:true,citations:true,columns:{referenced:false}},initialScope:{mode:'selected_items',items:[ref],collection:null}});
    await controller.refreshLocal();
    const oldMetrics=JSON.stringify(controller.state.rows[0]!.stored.metrics);
    const running=controller.fillGaps();await waiting;
    const start=Date.now();controller.cancel();await running;
    assert.ok(Date.now()-start<500,'停止不应等待全图重写或遍历');
    assert.equal((await fixture.storage.readCitationSummary!(identity,'citations',fixture.ctx)).value?.edgeCount,5200);
    assert.equal(JSON.stringify(controller.state.rows[0]!.stored.metrics),oldMetrics);
    await controller.fillGaps();
    const summary=(await fixture.storage.readCitationSummary!(identity,'citations',fixture.ctx)).value!;
    assert.equal(summary.edgeCount,5300);assert.equal(summary.pending,false);
    assert.equal(metricQueries,0);
    assert.ok(!('edges' in summary));
    assert.equal(f.messages.filter(message=>message.method==='getRecord'&&message.args[0]==='citations').length,0,'整个补全流程不得把旧图搬回主线程');
    const files=await readdir(join(f.directory,'store.json.journal'));let bytes=0;
    for(const name of files)if(name.endsWith('.json'))bytes+=(await readFile(join(f.directory,'store.json.journal',name))).byteLength;
    assert.ok(bytes<2*1024*1024,'5000条旧边不随每页重复写入');
    controller.dispose();
  }finally{await f.cleanup();}
});
