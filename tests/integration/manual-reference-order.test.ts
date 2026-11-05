import test from 'node:test';import assert from 'node:assert/strict';
import {createManualReferenceOrder,type ReferenceOrderEditor} from '../../src/app/adapters/manual-reference-order.js';
import {setup} from '../modules/storage/helpers.js';import type {RuntimeZotero} from '../../src/app/runtime.js';
import {createWorkIdentity} from '../../src/contracts/identity.js';import {createProvenance} from '../../src/contracts/provenance.js';import type {StoredCitationGraph} from '../../src/contracts/storage.js';
import {createMockJobContext} from '../../src/contracts/mocks/index.js';import {encodeCitationCache,decodeCitationCache,citationCacheSummary} from '../../src/modules/storage/citation-cache.js';
async function fixture(){const f=setup(),item={libraryId:1,itemKey:'ITEM0001'},identity=(await f.storage.resolveIdentity(item,f.ctx)).value!,provenance=createProvenance({provider:'crossref',fetchedAt:f.ctx.now()});
 const graph:StoredCitationGraph={identity,direction:'references',referenceDoiList:[null,null,null],unpositionedDois:['10.1000/a','10.1000/b'],referenceOrderConfirmed:false,counts:[{provider:'crossref',count:3,fetchedAt:f.ctx.now()}],coverage:[],schemaVersion:'1.3.8',edges:['10.1000/a','10.1000/b'].map(doi=>({citingWork:identity,citedWork:createWorkIdentity({doi}),provenance,unresolved:false,unresolvedLabel:null}))};
 await f.storage.writeCitationGraph(graph,f.ctx);return{...f,item,identity,graph};}
async function until(test:()=>boolean){for(let i=0;i<100&&!test();i++)await new Promise(r=>setTimeout(r,0));assert.ok(test())}
test('确认写回精简DOI编号，空位和未完成+保留，读回取消*并有历史和撤销记录',async()=>{
 const f=await fixture();let editor:ReferenceOrderEditor|undefined;
 const open=createManualReferenceOrder(f.storage,{}as RuntimeZotero,args=>{editor=args;return{close(){}}});const pending=open(f.item,f.ctx);await until(()=>!!editor);
 const result=await editor!.save({slots:['10.1000/b',null,'10.1000/a'],unplaced:[]});assert.equal(result.ok,true);assert.equal((await pending).ok,true);
 const saved=(await f.storage.readCitationGraph(f.identity,'references',f.ctx)).value!;assert.deepEqual(saved.referenceDoiList,['10.1000/b',null,'10.1000/a']);assert.equal(saved.referenceOrderConfirmed,true);
 const cache=encodeCitationCache(saved);assert.equal(citationCacheSummary(cache).pending,true);assert.equal(citationCacheSummary(cache).referenceOrderConfirmed,true);assert.deepEqual(decodeCitationCache(cache).referenceDoiList,saved.referenceDoiList);
 const history=(await Promise.all((await f.backend.listHistoryScopes()).map(scope=>f.backend.listHistory(scope)))).flat();const entry=history.filter(value=>value.action==='write_citations').at(-1)!;assert.ok(entry.undoToken);await f.storage.undo(entry.undoToken!,f.ctx);assert.equal((await f.storage.readCitationGraph(f.identity,'references',f.ctx)).value?.referenceOrderConfirmed,false);
});
test('取消/停止不写回，窗口重复打开受限',async()=>{
 const f=await fixture();let editor:ReferenceOrderEditor|undefined,writes=0;const original=f.storage.writeCitationGraph;f.storage.writeCitationGraph=async(...args)=>{writes++;return original(...args)};
 const open=createManualReferenceOrder(f.storage,{}as RuntimeZotero,args=>{editor=args;return{close(){}}}),ctx=createMockJobContext(),pending=open(f.item,ctx);await until(()=>!!editor);
 assert.equal((await open(f.item,f.ctx)).ok,false);editor!.cancel();assert.equal((await pending).ok,false);assert.equal(writes,0);
 await assert.rejects(editor!.loadMetadata!('10.1000/a'));
 editor=undefined;const cancelled=createMockJobContext(),second=open(f.item,cancelled);await until(()=>!!editor);cancelled.cancel();assert.equal((await second).ok,false);assert.equal(writes,0);
 assert.equal((await editor!.save({slots:['10.1000/b','10.1000/a',null],unplaced:[]})).ok,false);
});
test('后台更新或丢失 DOI 时拒绝旧草稿，失败仍保留排序窗口',async()=>{
 const f=await fixture();let editor:ReferenceOrderEditor|undefined;const open=createManualReferenceOrder(f.storage,{}as RuntimeZotero,args=>{editor=args;return{close(){}}});const pending=open(f.item,f.ctx);await until(()=>!!editor);
 assert.equal((await editor!.save({slots:['10.1000/a',null,null],unplaced:[]})).ok,false);
 await f.storage.writeCitationGraph({...f.graph,counts:[{provider:'crossref',count:4,fetchedAt:f.ctx.now()}]},f.ctx);
 const stale=await editor!.save(editor!.draft);assert.equal(stale.ok,false);assert.match(stale.message,/后台更新/);editor!.cancel();await pending;
});
test('自动确认后仍可手动补入未定位DOI，保留已识别编号并持久化',async()=>{
 const f=await fixture();await f.storage.writeCitationGraph({...f.graph,referenceDoiList:['10.1000/a',null,null],unpositionedDois:['10.1000/b'],referenceOrderConfirmed:true,edges:f.graph.edges.map(edge=>({...edge,...(edge.citedWork.doi==='10.1000/a'?{referenceNumber:1}:{})}))},f.ctx);
 let editor:ReferenceOrderEditor|undefined;const open=createManualReferenceOrder(f.storage,{}as RuntimeZotero,args=>{editor=args;return{close(){}}});const pending=open(f.item,f.ctx);await until(()=>!!editor);
 assert.deepEqual(editor!.draft,{slots:['10.1000/a',null,null],unplaced:['10.1000/b']});
 assert.equal((await editor!.save({slots:['10.1000/a','10.1000/b',null],unplaced:[]})).ok,true);await pending;
 assert.deepEqual((await f.storage.readCitationGraph(f.identity,'references',f.ctx)).value?.referenceDoiList,['10.1000/a','10.1000/b',null]);
});

test('参考文献确认状态可以从√改回*并持久保留编号、空位与DOI',async()=>{
 const f=await fixture();await f.storage.writeCitationGraph({...f.graph,referenceDoiList:['10.1000/a',null,'10.1000/b'],unpositionedDois:[],referenceOrderConfirmed:true},f.ctx);
 let editor:ReferenceOrderEditor|undefined;const open=createManualReferenceOrder(f.storage,{}as RuntimeZotero,args=>{editor=args;return{close(){}}});const pending=open(f.item,f.ctx);await until(()=>!!editor);
 assert.equal(editor!.confirmed,true);assert.equal((await editor!.save(editor!.draft,false)).ok,true);await pending;
 const saved=(await f.storage.readCitationGraph(f.identity,'references',f.ctx)).value!;assert.equal(saved.referenceOrderConfirmed,false);assert.deepEqual(saved.referenceDoiList,['10.1000/a',null,'10.1000/b']);assert.equal(citationCacheSummary(encodeCitationCache(saved)).referenceOrderConfirmed,false);
});
test('被引列表使用citing DOI且打开和本地展示不请求网络',async()=>{
 const f=await fixture();await f.storage.writeCitationGraph({...f.graph,direction:'citations',edges:[{...f.graph.edges[0]!,citingWork:createWorkIdentity({doi:'10.1000/incoming'}),citedWork:f.identity}]},f.ctx);
 let editor:ReferenceOrderEditor|undefined;const z={Translate:{Search:class{constructor(){throw Error('不应查询外部')}}}}as unknown as RuntimeZotero;
 const pending=createManualReferenceOrder(f.storage,z,args=>{editor=args;return{close(){}}})(f.item,f.ctx,'citations');await until(()=>!!editor);
 assert.deepEqual(editor!.draft.slots,['10.1000/incoming']);assert.equal(editor!.direction,'citations');assert.deepEqual(await editor!.loadMetadata!('10.1000/incoming'),{title:null,year:null,journal:null});editor!.cancel();await pending;
});
