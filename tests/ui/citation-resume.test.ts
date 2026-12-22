import assert from 'node:assert/strict';
import test from 'node:test';
import { setup,seedItem } from '../modules/storage/helpers.js';
import { createCitationsService } from '../../src/modules/citations/service.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { createFieldSelection } from '../../src/ui/types.js';
import { createMockServices,fixtureItemRef } from '../../src/contracts/mocks/index.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import { createStubProvider,createFakeHttp,settingsStore,edgeFor,otherIdentity,emptyPage } from '../modules/citations/helpers.js';
import { ProviderFailureError } from '../../src/core/failure.js';
import { citationError } from '../../src/modules/citations/errors.js';
import { statusLine } from '../../src/ui/scan-state.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { fixtureIdentity, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { partial, succeeded } from '../../src/contracts/results.js';
import { metric } from './helpers.js';

test('补充缺失会续抓已有总次数的清单；停止落盘，下一次继续，只抓勾选方向',async()=>{
  const fixture=setup({items:[seedItem({fields:{DOI:'10.1234/abc'}})]});const ref=fixtureItemRef({libraryId:1,itemKey:'ITEM0001'});
  const identity=(await fixture.identity.resolve(ref,fixture.ctx)).value!;
  await fixture.storage.writeCitationGraph({identity,direction:'citations',edges:[edgeFor(identity,'citations',otherIdentity('10.9000/p0'),'openalex')],counts:[{provider:'openalex',count:3,fetchedAt:fixture.ctx.now()}],coverage:[{provider:'openalex',cursor:'1',fetched:1,exhausted:false,truncatedReason:'old cap'}],schemaVersion:CONTRACTS_VERSION},fixture.ctx);
  await fixture.storage.writeCitationGraph({identity,direction:'references',edges:[],counts:[{provider:'openalex',count:0,fetchedAt:fixture.ctx.now()}],coverage:[],schemaVersion:CONTRACTS_VERSION},fixture.ctx);
  const settings=settingsStore([{id:'openalex'}]);
  let controller:ReturnType<typeof createScanController>;let stopped=false;
  const provider=createStubProvider({id:'openalex',pages(request){
    assert.equal(request.direction,'citations');
    if(request.cursor==='2'&&!stopped){stopped=true;controller.cancel();throw Error('aborted');}
    const n=Number(request.cursor??0);
    return {...emptyPage(),edges:[edgeFor(identity,'citations',otherIdentity(`10.9000/p${n}`),'openalex')],nextCursor:n<2?String(n+1):null,exhausted:n>=2,reportedCount:3};
  }});
  const {services}=createMockServices();services.storage=fixture.storage;services.identity=fixture.identity;
  services.settings.readModule=settings.readModule;
  services.citations=createCitationsService({storage:fixture.storage,settings,providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
  services.citations.statistics=async()=>{throw Error('已有总数，无需重新查询统计');};
  controller=createScanController({services,initialScope:{mode:'selected_items',items:[ref],collection:null},initialFields:createFieldSelection({abstract:false,fulltext:false,metrics:false,affiliation:false,columns:{citing:true,referenced:false}})});
  const observed: Array<{total:number;label:string|null}> = [];
  controller.subscribe(state=>observed.push({total:state.progress.total,label:state.progress.currentLabel}));
  await controller.fillGaps();
  assert.ok(observed.some(value=>value.label?.includes('已保存')),'分页进度不能被窗口丢弃');
  assert.ok(observed.every(value=>value.total===1),'子服务进度不能改写所选篇数');
  assert.equal((await fixture.storage.readCitationGraph(identity,'citations',fixture.ctx)).value?.coverage[0]?.cursor,'2');
  const calls=provider.pageRequests.length;
  await controller.fillGaps();
  const saved=(await fixture.storage.readCitationGraph(identity,'citations',fixture.ctx)).value!;
  assert.equal(provider.pageRequests[calls]?.cursor,'2');
  assert.equal(saved.edges.length,3);assert.equal(saved.counts[0]?.count,3);
  assert.equal(saved.coverage[0]?.exhausted,true);
  const finished=provider.pageRequests.length;
  await controller.fillGaps();
  assert.equal(provider.pageRequests.length,finished);
});

test('所有所选引文接口停用后停止剩余批次并明确提示稍后再试',async()=>{
  const fixture=setup({items:[seedItem({ fields: { DOI: '10.1234/abc' } }),seedItem({itemKey:'ITEM0002',fields:{DOI:'10.9000/second'}})]});
  const {services}=createMockServices();services.storage=fixture.storage;services.identity=fixture.identity;
  const settings=settingsStore([{id:'openalex'}]);services.settings.readModule=settings.readModule;
  const provider=createStubProvider({id:'openalex',pages(){throw new ProviderFailureError(citationError('rate_limited','HTTP429','openalex',429));}});
  services.citations=createCitationsService({storage:fixture.storage,settings,providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
  const controller=createScanController({services,initialScope:{mode:'selected_items',items:[fixtureItemRef({itemKey:'ITEM0001'}),fixtureItemRef({itemKey:'ITEM0002'})],collection:null},initialFields:createFieldSelection({abstract:false,fulltext:false,metrics:false,affiliation:false,columns:{citing:true,referenced:false}})});
  await controller.fillGaps();
  assert.equal(provider.pageRequests.length,1);
  assert.match(statusLine(controller.state),/所有可用引文接口.*隔一会再尝试抓取/);
  assert.equal(controller.state.summary?.pending,0,'逐列遍历所有条目，暂停来源不能跳过后面的字段检查');
});

test('老记录没有覆盖信息但计数与关系齐全时不算待补全，补全不再重抓',async()=>{
  const fixture=setup({items:[seedItem({fields:{DOI:'10.1234/abc'}})]});const ref=fixtureItemRef({libraryId:1,itemKey:'ITEM0001'});
  const identity=(await fixture.identity.resolve(ref,fixture.ctx)).value!;
  await fixture.storage.writeCitationGraph({identity,direction:'citations',edges:[edgeFor(identity,'citations',otherIdentity('10.9000/p0'),'openalex'),edgeFor(identity,'citations',otherIdentity('10.9000/p1'),'openalex')],counts:[{provider:'openalex',count:2,fetchedAt:fixture.ctx.now()}],coverage:[],schemaVersion:CONTRACTS_VERSION},fixture.ctx);
  await fixture.storage.writeCitationGraph({identity,direction:'references',edges:[],counts:[{provider:'openalex',count:0,fetchedAt:fixture.ctx.now()}],coverage:[],schemaVersion:CONTRACTS_VERSION},fixture.ctx);
  const {services}=createMockServices();services.storage=fixture.storage;services.identity=fixture.identity;
  const settings=settingsStore([{id:'openalex'}]);services.settings.readModule=settings.readModule;
  const provider=createStubProvider({id:'openalex',pages(){throw Error('已补全的条目不应再抓');}});
  services.citations=createCitationsService({storage:fixture.storage,settings,providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
  const controller=createScanController({services,initialScope:{mode:'selected_items',items:[ref],collection:null},initialFields:createFieldSelection({abstract:false,fulltext:false,metrics:false,affiliation:false,columns:{citing:true,referenced:false}})});
  await controller.refreshLocal();
  const row=controller.state.rows[0]!;
  assert.equal(row.stored.citationPending?.citing,false,'没有覆盖信息不代表待续抓');
  await controller.fillGaps();
  assert.equal(provider.pageRequests.length,0);
  assert.equal(controller.state.summary?.items.length,1,'即使字段已具备仍完成该条目的逐列检查');
});

test('来源持续报错不算待续抓，只有游标或临时受限才算',async()=>{
  const {citationGraphPending,citationOrderBlocked}=await import('../../src/contracts/citations.js');
  const base={counts:[{provider:'openalex',count:5,fetchedAt:'2026-01-02T00:00:00.000Z'}],edges:[{},{},{},{},{}]};
  assert.equal(citationGraphPending({...base,coverage:[{provider:'openalex',cursor:null,fetched:5,exhausted:true,truncatedReason:null}]}),false);
  assert.equal(citationGraphPending({...base,coverage:[{provider:'openalex',cursor:'next',fetched:50,exhausted:false,truncatedReason:'达到每来源分页上限 20 页'}]}),true,'有游标就能接着抓');
  assert.equal(citationGraphPending({...base,coverage:[{provider:'openalex',cursor:null,fetched:0,exhausted:false,truncatedReason:'来源处于限流等待，保留断点'}]}),true,'限流是临时受限，下次还能补');
  assert.equal(citationGraphPending({...base,coverage:[{provider:'openalex',cursor:null,fetched:0,exhausted:false,truncatedReason:'来源暂未完成：access_denied (403)'}]}),false,'Key 无效重试也不会变好');
  assert.equal(citationGraphPending({...base,coverage:[{provider:'openalex',cursor:null,fetched:0,exhausted:false,truncatedReason:null}]}),false,'没参与过的来源不算待续抓');
  assert.equal(citationGraphPending({...base,edges:[],coverage:[]}),true,'老记录数量不够时仍要续抓');
  const exhausted={provider:'openalex',cursor:null,fetched:5,exhausted:true,truncatedReason:null};
  const limitedEmpty={provider:'semantic_scholar',cursor:null,fetched:0,exhausted:false,truncatedReason:'来源处于限流等待，保留断点'};
  assert.equal(citationOrderBlocked(true,[exhausted,limitedEmpty]),false,'仅本轮抓到 0 条且无游标的限流来源不阻塞排序');
  assert.equal(citationOrderBlocked(true,[exhausted,{...limitedEmpty,fetched:2}]),true,'已经抓到部分内容的来源仍要等待');
  assert.equal(citationOrderBlocked(true,[exhausted,{...limitedEmpty,cursor:'next'}]),true,'仍有游标的来源仍要等待');
  assert.equal(citationOrderBlocked(true,[exhausted]),true,'pending 与覆盖信息矛盾时保守等待');
  assert.equal(citationOrderBlocked(true,[]),true,'老记录无法判断时保守等待');
  assert.equal(citationOrderBlocked(false,[limitedEmpty]),false,'没有 pending 时直接排序');
});

test('顶部状态行不再重复进度条里的数字与当前条目',async()=>{
  const {createScanState,statusLine}=await import('../../src/ui/scan-state.js');
  const running=createScanState({phase:'running',progress:{total:5,completed:2,succeeded:1,failed:0,skipped:0,currentLabel:'文献 A'}});
  assert.equal(statusLine(running),'');
  assert.equal(statusLine(createScanState({phase:'cancelling'})),'正在停止…');
});

test('真实菜单旧接线即使忽略传入取消信号，控制器仍强制把停止传给服务',async()=>{
 const f=setup({items:[seedItem({fields:{DOI:'10.1234/abc'}})]}),mock=createMockServices();let entered!:()=>void;const reached=new Promise<void>(r=>entered=r);let observed:AbortSignal|undefined;
 mock.services.identity=f.identity;mock.services.storage=f.storage;mock.services.abstract.findAbstract=async(_id,ctx)=>{observed=ctx.signal;entered();await new Promise<void>(resolve=>ctx.signal.addEventListener('abort',()=>resolve(),{once:true}));return {status:'cancelled',value:null,error:null,provenance:null,note:null,attempts:[]}};
 const controller=createScanController({services:mock.services,initialScope:{mode:'selected_items',items:[{libraryId:1,itemKey:'ITEM0001'}],collection:null},initialFields:{abstract:true,fulltext:false,citations:false,metrics:false,affiliation:false},createContext:jobId=>({...f.ctx,jobId,signal:new AbortController().signal})});
 const running=controller.fillGaps();await reached;controller.cancel();assert.equal(observed?.aborted,true);await running;assert.equal(controller.state.phase,'cancelled');controller.dispose();
});

const provenance = fixtureProvenance({ provider: 'crossref' });
const ref = (key: string) => fixtureItemRef({ itemKey: key });

function harness(keys: string[]) {
  const mock = createMockServices({
    identity: {
      resolve: async item => succeeded(fixtureIdentity({ item, title: `题名 ${item.itemKey}` }), provenance),
      resolveJournal: async () => succeeded(fixtureIdentity().journal, provenance),
    },
  });
  const counters = { edges: 0, lookups: 0 };
  const controller = createScanController({
    services: mock.services,
    label: item => item.itemKey,
    now: () => '2026-01-02T03:04:05.000Z',
    createContext: (jobId, signal, onProgress) => createMockJobContext({ jobId, signal, reportProgress: onProgress }),
  });
  controller.setScope({ mode: 'selected_items', items: keys.map(ref), collection: null });
  for (const field of ['abstract', 'fulltext', 'affiliation'] as const) controller.toggleField(field, false);
  return { controller, mock, counters };
}

test('带 + 的条目：来源已给总数但标记 pending 时仍要继续抓取，不被跳过', async () => {
  const { controller, mock, counters } = harness(['K1']);
  mock.services.storage.readCitationSummary = async (identity, direction) => succeeded({
    identity, direction, counts: [], coverage: [], schemaVersion: '1.3.9',
    count: direction === 'references' ? 37 : 0, edgeCount: 0,
    pending: direction === 'references', referenceOrderConfirmed: true,
  }, provenance);
  mock.services.citations.fetchEdges = async (identity, direction) => {
    counters.edges += 1;
    return succeeded({ identity, direction, edges: [], coverage: [], provenance, budgetReached: false }, provenance);
  };
  controller.toggleField('metrics', false);
  await controller.refreshLocal();
  const row = controller.state.rows[0]!;
  assert.equal(row.stored.citationCounts.referenced, 37, '总数已知');
  assert.equal(row.stored.citationPending?.referenced, true, '但仍带 +');
  await controller.fillGaps();
  assert.ok(counters.edges > 0, '带 + 就必须继续抓取');
});

test('带 + 的条目：图里有续抓游标时同样不被跳过', async () => {
  const { controller, mock, counters } = harness(['K1']);
  delete mock.services.storage.readCitationSummary;
  mock.services.storage.readCitationGraph = async (identity, direction) => succeeded({
    identity, direction, edges: [],
    counts: [{ provider: 'openalex', count: 37, fetchedAt: provenance.fetchedAt }],
    coverage: [{ provider: 'openalex', cursor: 'next', fetched: 37, exhausted: false, truncatedReason: '达到每来源分页上限 20 页' }],
    schemaVersion: '1.3.9',
  }, provenance);
  mock.services.citations.fetchEdges = async (identity, direction) => {
    counters.edges += 1;
    return succeeded({ identity, direction, edges: [], coverage: [], provenance, budgetReached: false }, provenance);
  };
  controller.toggleField('metrics', false);
  await controller.refreshLocal();
  assert.equal(controller.state.rows[0]!.stored.citationPending?.referenced, true);
  await controller.fillGaps();
  assert.ok(counters.edges > 0, '有游标就要接着抓');
});

test('分区列带 + 时仍会查询缺的体系，不被跳过', async () => {
  const { controller, mock, counters } = harness(['K1']);
  for (const field of ['citations'] as const) controller.toggleField(field, false);
  mock.services.storage.metrics = { readMetrics: async () => succeeded([metric('jcr_quartile', 'Q1')], provenance) };
  mock.services.metrics.lookupJournal = async () => { counters.lookups += 1; return succeeded([metric('cas_major', '1区')], provenance); };
  await controller.refreshLocal();
  await controller.fillGaps();
  assert.ok(counters.lookups > 0, '缺中科院体系仍要查');
});

test('某一方向限流后：其余方向照抓，带 + 的方向写明原因，汇总里单列待续抓', async () => {
  const { controller, mock, counters } = harness(['K1', 'K2']);
  delete mock.services.storage.readCitationSummary;
  mock.services.storage.readCitationGraph = async (identity, direction) => succeeded({
    identity, direction, edges: [],
    counts: [{ provider: 'openalex', count: 37, fetchedAt: provenance.fetchedAt }],
    coverage: [{ provider: 'openalex', cursor: null, fetched: 10, exhausted: false, truncatedReason: '来源处于限流等待，保留断点' }],
    schemaVersion: '1.3.9',
  }, provenance);
  mock.services.storage.writeCitationGraph = async () => succeeded({ status: 'skipped', writtenFields: [], reason: '引文图未变化', conflictPreview: null, undoToken: null }, provenance);
  mock.services.citations.fetchEdges = async (identity, direction) => {
    counters.edges += 1;
    return partial({ identity, direction, edges: [], coverage: [], provenance, budgetReached: false, sourcesPaused: direction === 'references' }, provenance, '所有可用引文接口本次已停用');
  };
  controller.toggleField('metrics', false);
  await controller.refreshLocal();
  await controller.fillGaps();
  // 第 1 篇：被引 + 参考文献各一次；第 2 篇：被引照抓，参考文献仍会重试一次并写明原因。
  // 「某方向本轮停用」不能变成整批静默跳过：另一个方向、以及后面每一篇都要各自尝试。
  assert.equal(counters.edges, 4, '限流只影响那一个方向，不能整篇或整批静默跳过');
  const message = controller.state.rows[1]!.fieldMessages?.citations ?? '';
  assert.match(message, /停用|没有补齐/, '第二篇要写明 + 还在的原因');
  assert.equal(controller.state.summary?.citationsPending, 2, '两篇都记为待续抓');
  assert.match(statusLine(controller.state), /引文待续抓 2 篇/, '汇总里单列待续抓，不混进跳过');
});
