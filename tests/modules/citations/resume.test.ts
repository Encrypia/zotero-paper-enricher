import assert from 'node:assert/strict';
import test from 'node:test';
import { createCitationsService } from '../../../src/modules/citations/service.js';
import { setup } from '../storage/helpers.js';
import { createFakeHttp,createStubProvider,emptyPage,edgeFor,otherIdentity,seedIdentity,settingsStore } from './helpers.js';
import { createMockJobContext } from '../../../src/contracts/mocks/index.js';
import type { CitationProviderPageRequest } from '../../../src/modules/citations/types.js';
import { ProviderFailureError } from '../../../src/core/failure.js';
import { citationError } from '../../../src/modules/citations/errors.js';
import { CONTRACTS_VERSION } from '../../../src/contracts/version.js';
import { createRateLimiter } from '../../../src/core/rate-limit.js';

const budget={depth:1 as const,maxEdges:Number.MAX_SAFE_INTEGER};
const seed=seedIdentity();
function page(request:CitationProviderPageRequest,total=5){
  const n=Number(request.cursor??0);
  return {...emptyPage(),edges:[edgeFor(seed,request.direction,otherIdentity(`10.9000/p${n}`),'stub')],nextCursor:n+1<total?String(n+1):null,exhausted:n+1>=total,reportedCount:total};
}

test('进度里报告「已导入/总数」，与来源的总量对得上',async()=>{
  const fixture=setup();const labels:string[]=[];
  const provider=createStubProvider({pages:r=>page(r,5)});
  const service=createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client,pageSize:1});
  const ctx=createMockJobContext({reportProgress:update=>{if(update.currentLabel)labels.push(update.currentLabel)}});
  const result=await service.fetchEdges(seed,'references',budget,ctx);
  assert.equal(result.status,'success');
  assert.ok(labels.length,'应有进度');
  // 第一页之前还不知道总量：只报条数，不编一个分母；拿到来源报告的总量后变成 1/5 … 5/5
  assert.ok(labels.some(label=>/已保存 0 条/.test(label)),labels.join(' | '));
  assert.ok(labels.some(label=>/已保存 1\/5/.test(label)),labels.join(' | '));
  const last=labels[labels.length-1]!;
  assert.match(last,/已保存 5\/5/);
  assert.match(last,/参考文献/,'说明是哪一个方向');
  // 总数未知时退化成「N 条」，不要瞎编一个分母
  const fixture2=setup();const unknown=createStubProvider({pages:r=>({...page(r,2),reportedCount:null})});
  const labels2:string[]=[];
  const service2=createCitationsService({storage:fixture2.storage,settings:settingsStore([{id:'stub'}]),providers:[unknown],http:createFakeHttp(()=>({body:{}})).client,pageSize:10});
  await service2.fetchEdges(seed,'citations',budget,createMockJobContext({reportProgress:update=>{if(update.currentLabel)labels2.push(update.currentLabel)}}));
  assert.ok(labels2.some(label=>/已保存 \d+ 条/.test(label)&&!/\//.test(label)),labels2.join(' | '));
});

test('逐页保存后停止，重建服务从旧游标继续，已有边与计数保留且不重复',async()=>{
  const fixture=setup();const ctx=createMockJobContext();let stopped=false;
  const provider=createStubProvider({pages(request){if(request.cursor==='2'&&!stopped){stopped=true;ctx.cancel();throw Error('aborted');}return page(request);}});
  const make=()=>createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
  assert.equal((await make().fetchEdges(seed,'citations',budget,ctx)).status,'cancelled');
  const saved=await fixture.storage.readCitationGraph(seed,'citations',fixture.ctx);
  assert.equal(saved.value?.edges.length,2);assert.equal(saved.value?.coverage[0]?.cursor,'2');
  const count=provider.pageRequests.length;
  const second=await make().fetchEdges(seed,'citations',budget,createMockJobContext());
  assert.equal(provider.pageRequests[count]?.cursor,'2');
  assert.equal(second.value?.edges.length,5);assert.equal(second.value?.coverage[0]?.exhausted,true);
  assert.equal(new Set(second.value?.edges.map(e=>e.citingWork.doi)).size,5);
  assert.equal((await fixture.storage.readCitationGraph(seed,'citations',fixture.ctx)).value?.counts[0]?.count,5);
  const calls=provider.pageRequests.length;
  await make().fetchEdges(seed,'citations',budget,createMockJobContext());
  assert.equal(provider.pageRequests.length,calls,'抓完的来源不再请求');
});

test('默认抓取超过20页直到来源结束；记录断点但不为每页复制撤销快照',async()=>{
  const fixture=setup();let undo=0;const putUndo=fixture.backend.putUndo;
  fixture.backend.putUndo=async(...args)=>{undo++;return putUndo(...args);};
  const provider=createStubProvider({pages:r=>page(r,25)});
  const service=createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client,pageSize:1});
  const result=await service.fetchEdges(seed,'references',budget,fixture.ctx);
  assert.equal(result.status,'success');assert.equal(result.value?.edges.length,25);assert.equal(provider.pageRequests.length,25);
  assert.equal(undo,0);
});

test('调用方给的分页预算生效：本次只翻 N 页，留游标下次继续',async()=>{
  const fixture=setup();
  const provider=createStubProvider({pages:r=>page(r,10)});
  const service=createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client,pageSize:1});
  const capped={...budget,maxPagesPerProvider:3};
  const first=await service.fetchEdges(seed,'references',capped,fixture.ctx);
  assert.equal(provider.pageRequests.length,3,'只翻预算允许的页数，不能一篇吃满整轮');
  assert.notEqual(first.status,'cancelled');
  const afterFirst=await fixture.storage.readCitationGraph(seed,'references',fixture.ctx);
  assert.equal(afterFirst.value?.coverage[0]?.exhausted,false,'还有页没抓完');
  assert.match(String(afterFirst.value?.coverage[0]?.truncatedReason),/下次补全/);
  await service.fetchEdges(seed,'references',capped,createMockJobContext());
  assert.equal(provider.pageRequests.length,6,'下一次预算从保存的游标继续');
});

test('循环游标会停止该来源并保留进度，去重不会丢弃已有记录',async()=>{
  const fixture=setup();const provider=createStubProvider({pages:r=>({...page({...r,cursor:null}),nextCursor:'loop',exhausted:false})});
  const service=createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
  const result=await service.fetchEdges(seed,'citations',budget,fixture.ctx);
  assert.equal(result.status,'partial');assert.equal(result.value?.edges.length,1);
  assert.equal(provider.pageRequests.length,2);assert.match(result.value?.coverage[0]?.truncatedReason??'',/循环游标/);
});

test('断点写入失败不推进磁盘游标，重试仍能补齐未保存的页',async()=>{
  const fixture=setup();let fail=true;
  const write=fixture.storage.writeCitationGraph;
  fixture.storage.writeCitationGraph=async(graph,ctx,options)=>{if(fail&&graph.edges.length===2){fail=false;throw Error('disk failure');}return write(graph,ctx,options);};
  const provider=createStubProvider({pages:r=>page(r,3)});
  const make=()=>createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
  assert.equal((await make().fetchEdges(seed,'citations',budget,fixture.ctx)).status,'failed');
  assert.equal((await fixture.storage.readCitationGraph(seed,'citations',fixture.ctx)).value?.coverage[0]?.cursor,'1');
  const before=provider.pageRequests.length;
  assert.equal((await make().fetchEdges(seed,'citations',budget,fixture.ctx)).value?.edges.length,3);
  assert.equal(provider.pageRequests[before]?.cursor,'1');
});

test('旧游标HTTP400失效时保留已有关系，从头去重后继续',async()=>{
  const fixture=setup();
  await fixture.storage.writeCitationGraph({identity:seed,direction:'citations',edges:[edgeFor(seed,'citations',otherIdentity('10.9000/p0'),'stub')],counts:[],coverage:[{provider:'stub',cursor:'expired',fetched:1,exhausted:false,truncatedReason:'old cap'}],schemaVersion:CONTRACTS_VERSION},fixture.ctx);
  const provider=createStubProvider({pages:r=>{if(r.cursor==='expired')throw new ProviderFailureError(citationError('invalid_response','Expired cursor','stub',400));return page(r,3);}});
  const service=createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
  const result=await service.fetchEdges(seed,'citations',budget,fixture.ctx);
  assert.equal(result.value?.edges.length,3);assert.equal(result.value?.coverage[0]?.exhausted,true);
  assert.equal(provider.pageRequests[0]?.cursor,'expired');assert.equal(provider.pageRequests[1]?.cursor,null);
});

test('已有来源抓完不重复请求，补抓没有覆盖记录的新来源并保留限流断点',async()=>{
  const fixture=setup();
  await fixture.storage.writeCitationGraph({identity:seed,direction:'references',edges:[edgeFor(seed,'references',otherIdentity('10.9000/existing'),'a')],counts:[],coverage:[{provider:'a',cursor:null,fetched:1,exhausted:true,truncatedReason:null}],schemaVersion:CONTRACTS_VERSION},fixture.ctx);
  const a=createStubProvider({id:'a',pages(){throw Error('Must skip completed source');}});
  const b=createStubProvider({id:'b',pages(){throw new ProviderFailureError(citationError('rate_limited','HTTP429','b',429));}});
  const service=createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'a'},{id:'b'}]),providers:[a,b],http:createFakeHttp(()=>({body:{}})).client});
  const result=await service.fetchEdges(seed,'references',budget,fixture.ctx);
  assert.equal(result.status,'partial');assert.equal(result.value?.edges.length,1);assert.equal(a.pageRequests.length,0);
  const saved=(await fixture.storage.readCitationGraph(seed,'references',fixture.ctx)).value!;
  assert.equal(saved.coverage.find(c=>c.provider==='b')?.exhausted,false);
  assert.match(saved.coverage.find(c=>c.provider==='b')?.truncatedReason??'',/rate_limited/);
});

test('限流后本次任务不再请求该来源，即使冷却已过；下一任务可以再次尝试',async()=>{
  const fixture=setup();let clock=Date.now();
  const limiter=createRateLimiter({minIntervalMs:0,now:()=>clock});
  const provider=createStubProvider({pages(){throw new ProviderFailureError(citationError('rate_limited','HTTP429','stub',429));}});
  const service=createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client,rateLimiter:limiter,blockDurationMs:1});
  const ctx=createMockJobContext();
  const first=await service.fetchEdges(seed,'citations',budget,ctx);
  assert.equal(first.value?.sourcesPaused,true);assert.match(first.note??'',/隔一会再尝试抓取/);
  clock+=600000;
  await service.fetchEdges(seed,'references',budget,ctx);
  assert.equal(provider.pageRequests.length,1,'同一次任务不在冷却后偷偷重新启用');
  await service.fetchEdges(seed,'citations',budget,createMockJobContext());
  assert.equal(provider.pageRequests.length,2);
});

test('来源忽略取消信号时立即停止，晚返回不能保存，下一次从旧游标继续',async()=>{
 const fixture=setup();const ctx=createMockJobContext();let ready!:()=>void,late!:()=>void;let hang=true;
 const reached=new Promise<void>(r=>ready=r),gate=new Promise<void>(r=>late=r);
 const provider=createStubProvider({pages:async request=>{if(request.cursor==='1'&&hang){ready();await gate;}return page(request,3);}});
 const make=()=>createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
 const running=make().fetchEdges(seed,'references',budget,ctx);await reached;const start=Date.now();ctx.cancel();
 assert.equal((await running).status,'cancelled');assert.ok(Date.now()-start<300);
 assert.equal((await fixture.storage.readCitationGraph(seed,'references',fixture.ctx)).value?.coverage[0]?.cursor,'1');
 hang=false;const calls=provider.pageRequests.length;await make().fetchEdges(seed,'references',budget,createMockJobContext());
 assert.equal(provider.pageRequests[calls]?.cursor,'1');late();await new Promise(r=>setTimeout(r,5));
 const saved=(await fixture.storage.readCitationGraph(seed,'references',fixture.ctx)).value!;assert.equal(saved.edges.length,3);assert.equal(saved.coverage[0]?.exhausted,true);
});

test('连续立即返回的缓存页会让出事件循环，定时器停止可执行且当前页断点保存',async()=>{
 const fixture=setup(),ctx=createMockJobContext();let schedule=true;
 const provider=createStubProvider({pages:request=>{if(schedule){schedule=false;setTimeout(()=>ctx.cancel(),0);}return page(request,100)}});
 const service=createCitationsService({storage:fixture.storage,settings:settingsStore([{id:'stub'}]),providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
 const result=await service.fetchEdges(seed,'references',budget,ctx);
 assert.equal(result.status,'cancelled');assert.equal(provider.pageRequests.length,1);
 const saved=(await fixture.storage.readCitationGraph(seed,'references',fixture.ctx)).value!;
 assert.equal(saved.coverage[0]?.cursor,'1');assert.equal(saved.edges.length,1);
});
