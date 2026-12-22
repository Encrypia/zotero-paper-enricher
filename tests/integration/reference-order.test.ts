import {createScanController} from '../../src/ui/scan-controller.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { numberedReferenceDois,applyReferenceOrder,withPdfReferenceOrder } from '../../src/app/adapters/reference-order.js';
import {setup,seedItem} from '../modules/storage/helpers.js';
import {seedIdentity,otherIdentity,edgeFor} from '../modules/citations/helpers.js';
import {createMockServices,createMockJobContext} from '../../src/contracts/mocks/index.js';
import type {FulltextGateway} from '../../src/modules/fulltext/index.js';
import type {StoredCitationGraph} from '../../src/contracts/storage.js';
import {succeeded} from '../../src/contracts/results.js';
import {fixtureProvenance} from '../../src/contracts/mocks/fixtures.js';
const identity={...seedIdentity(),item:{libraryId:1,itemKey:'ITEM0001'}};
const graph=(pending=false):StoredCitationGraph=>({identity,direction:'references',edges:['10.9000/second','10.9000/first'].map(doi=>edgeFor(identity,'references',otherIdentity(doi),'stub')),counts:[{provider:'stub',count:3,fetchedAt:'2026-10-28T00:00:00Z'}],coverage:[{provider:'stub',fetched:2,exhausted:!pending,cursor:pending?'next':null,truncatedReason:null}],schemaVersion:'1.3.7',referenceOrderConfirmed:false});
const text='Body.\nReferences\n[1] First. https://doi.org/10.9000/first\n[2] No DOI available.\n[3] Second. doi:10.9000/second.\nAcknowledgments\n';
test('PDF编号匹配原顺序，无法解析DOI的编号留空；保留完整DOI集合',()=>{
 assert.deepEqual(numberedReferenceDois(text),['10.9000/first',null,'10.9000/second']);
 const ordered=applyReferenceOrder(graph(),numberedReferenceDois(text)!)!;
 assert.deepEqual(ordered.referenceDoiList,['10.9000/first',null,'10.9000/second']);assert.equal(ordered.referenceOrderConfirmed,true);
 assert.equal(applyReferenceOrder(graph(),['10.9000/first',null,null]),null);
 assert.equal(numberedReferenceDois('References\n[2] Second\n[1] First'),null);
 assert.equal(numberedReferenceDois('No reference heading'),null);
});
test('先补+再排序*；分页未完成不读取PDF，完成后不重抓来源，取消不会晚写入',async()=>{
 const f=setup();let stored=graph(true),reads=0,fetches=0,writes=0,late!:()=>void;let hang=false;
 f.storage.readCitationSummary=async()=>succeeded({identity,direction:'references',counts:stored.counts,coverage:stored.coverage,schemaVersion:'1.3.7',count:3,edgeCount:2,pending:!stored.coverage[0]!.exhausted,referenceOrderConfirmed:stored.referenceOrderConfirmed},fixtureProvenance());
 f.storage.readCitationGraph=async()=>succeeded(stored,fixtureProvenance());f.storage.writeCitationGraph=async value=>{writes++;stored=value;return succeeded({status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null},fixtureProvenance())};
 const mock=createMockServices();mock.services.citations.fetchEdges=async()=>{fetches++;return succeeded({identity,direction:'references',edges:[],coverage:stored.coverage,budgetReached:false,provenance:fixtureProvenance()},fixtureProvenance())};
 const gateway:FulltextGateway={listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},contentType:'application/pdf',fileExists:true}],getFileResolvers:async()=>[],addFileFromURLs:async()=>null,extractPdfText:async()=>{reads++;if(hang)await new Promise<void>(r=>late=r);return{text,totalPages:2,extractedPages:2}}};
 const service=withPdfReferenceOrder(mock.services.citations,f.storage,gateway),budget={depth:1 as const,maxEdges:100};
 await service.fetchEdges(identity,'references',budget,createMockJobContext());assert.equal(reads,0);assert.equal(fetches,1);
 stored=graph();await service.fetchEdges(identity,'references',budget,createMockJobContext());assert.equal(reads,1);assert.equal(fetches,1);assert.equal(writes,1);assert.equal(stored.referenceOrderConfirmed,true);
 stored=graph();hang=true;const ctx=createMockJobContext();const pending=service.fetchEdges(identity,'references',budget,ctx);while(reads<2)await new Promise(r=>setTimeout(r,1));ctx.cancel();
 assert.equal((await pending).status,'cancelled');late();await new Promise(r=>setTimeout(r,5));assert.equal(writes,1);
});

test('仅剩本轮抓到0条且限流的来源时不阻塞排序，pending 仍保留供续抓',async()=>{
 const f=setup(),mock=createMockServices();let stored=graph(),reads=0,writes=0,fetches=0;
 const coverage=[
  {provider:'openalex',cursor:null,fetched:3,exhausted:true,truncatedReason:null},
  {provider:'semantic_scholar',cursor:null,fetched:0,exhausted:false,truncatedReason:'来源处于限流等待，保留断点'},
 ];
 stored={...stored,coverage};
 f.storage.readCitationSummary=async()=>succeeded({identity,direction:'references',counts:stored.counts,coverage:stored.coverage,schemaVersion:'1.3.7',count:3,edgeCount:2,pending:true,referenceOrderConfirmed:stored.referenceOrderConfirmed},fixtureProvenance());
 f.storage.readCitationGraph=async()=>succeeded(stored,fixtureProvenance());
 f.storage.writeCitationGraph=async value=>{writes++;stored=value;return succeeded({status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null},fixtureProvenance())};
 mock.services.citations.fetchEdges=async()=>{fetches++;return succeeded({identity,direction:'references',edges:[],coverage:stored.coverage,budgetReached:false,provenance:fixtureProvenance()},fixtureProvenance())};
 const gateway:FulltextGateway={listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},contentType:'application/pdf',fileExists:true}],getFileResolvers:async()=>[],addFileFromURLs:async()=>null,extractPdfText:async()=>{reads++;return{text,totalPages:2,extractedPages:2}}};
 const service=withPdfReferenceOrder(mock.services.citations,f.storage,gateway),budget={depth:1 as const,maxEdges:100};
 const result=await service.fetchEdges(identity,'references',budget,createMockJobContext());
 assert.equal(fetches,1,'仍会尝试补抓续抓来源');
 assert.equal(reads,1,'本轮0条的限流来源不能阻塞PDF排序');
 assert.equal(writes,1);
 assert.equal(stored.referenceOrderConfirmed,true);
 assert.deepEqual(stored.referenceDoiList,['10.9000/first',null,'10.9000/second']);
 assert.equal(stored.coverage.find(value=>value.provider==='semantic_scholar')?.exhausted,false,'pending 继续保留供下次续抓');
 assert.match(result.note??'',/已按 PDF 原文编号保存/);
});

test('补全完整入口：两个方向均已抓完的*条目仍执行PDF排序，随后不重复读取',async()=>{
 const f=setup({items:[seedItem({fields:{DOI:'10.9000/item1'}})]}),mock=createMockServices();let stored=graph(),reads=0,fetches=0;
 const ref=identity.item!;const resolved=(await f.identity.resolve(ref,f.ctx)).value!;
 stored={...stored,identity:resolved};
 f.storage.readCitationSummary=async(id,direction)=>succeeded({identity:id,direction,counts:direction==='references'?stored.counts:[{provider:'stub',count:0,fetchedAt:fixtureProvenance().fetchedAt}],coverage:stored.coverage,schemaVersion:'1.3.7',count:direction==='references'?3:0,edgeCount:direction==='references'?2:0,pending:false,referenceOrderConfirmed:direction==='references'?stored.referenceOrderConfirmed:undefined},fixtureProvenance());
 f.storage.appendCitationPage=async()=>{throw Error('完整来源不应追加页')};
 f.storage.readCitationGraph=async()=>succeeded(stored,fixtureProvenance());
 f.storage.writeCitationGraph=async value=>{stored=value;return succeeded({status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null},fixtureProvenance())};
 mock.services.citations.fetchEdges=async()=>{fetches++;throw Error('不应重新抓取完整来源')};
 const gateway:FulltextGateway={listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},contentType:'application/pdf',fileExists:true}],getFileResolvers:async()=>[],addFileFromURLs:async()=>null,extractPdfText:async()=>{reads++;return{text,totalPages:2,extractedPages:2}}};
 const services={...mock.services,storage:f.storage,identity:f.identity,citations:withPdfReferenceOrder(mock.services.citations,f.storage,gateway)};
 const controller=createScanController({services,orderReferenceList:services.citations.fetchEdges,initialScope:{mode:'selected_items',items:[ref],collection:null},initialFields:{abstract:false,fulltext:false,metrics:false,affiliation:false,citations:true,columns:{citing:false,referenced:true,referenceOrder:true}},localFacts:{[`${ref.libraryId}/${ref.itemKey}`]:{hasFulltext:true}}});
 await controller.refreshLocal();assert.equal(controller.state.rows[0]?.stored.referenceOrderConfirmed,false);
 await controller.fillGaps();assert.equal(reads,1,'完整UI执行链必须到达PDF提取');assert.equal(fetches,0);assert.equal(stored.referenceOrderConfirmed,true);
 assert.deepEqual(stored.referenceDoiList,['10.9000/first',null,'10.9000/second']);
 assert.match(controller.state.rows[0]?.fieldMessages?.citations??'',/已按 PDF 原文编号保存/);
 await controller.fillGaps();assert.equal(reads,1,'已排序条目不重复读取PDF');controller.dispose();
});

test('PDF排序失败有明确原因，不把保留*伪报排序成功',async()=>{
 const f=setup(),mock=createMockServices();
 f.storage.readCitationSummary=async()=>succeeded({identity,direction:'references',counts:graph().counts,coverage:graph().coverage,schemaVersion:'1.3.7',count:3,edgeCount:2,pending:false,referenceOrderConfirmed:false},fixtureProvenance());
 const gateway:FulltextGateway={listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},contentType:'application/pdf',fileExists:true}],getFileResolvers:async()=>[],addFileFromURLs:async()=>null,extractPdfText:async()=>({text:'Unnumbered references',totalPages:1,extractedPages:1})};
 const result=await withPdfReferenceOrder(mock.services.citations,f.storage,gateway).fetchEdges(identity,'references',{depth:1,maxEdges:10},createMockJobContext());
 assert.equal(result.status,'partial');assert.match(result.note??'',/未识别到连续/);
});

test('坐标排序后再核对API，完整编号允许缺DOI，保留API来源计数',async()=>{
 const f=setup(),mock=createMockServices();let stored=graph();
 f.storage.readCitationSummary=async()=>succeeded({identity,direction:'references',counts:stored.counts,coverage:stored.coverage,schemaVersion:'1.3.7',count:3,edgeCount:2,pending:false,referenceOrderConfirmed:stored.referenceOrderConfirmed},fixtureProvenance());
 f.storage.readCitationGraph=async()=>succeeded(stored,fixtureProvenance());f.storage.writeCitationGraph=async v=>{stored=v;return succeeded({status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null},fixtureProvenance())};
 const gateway:FulltextGateway={listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},contentType:'application/pdf',fileExists:true}],getFileResolvers:async()=>[],addFileFromURLs:async()=>null,extractPdfText:async()=>{throw Error('不可退回纯文本解析')}};
 const result=await withPdfReferenceOrder(mock.services.citations,f.storage,gateway,{readLayout:async()=>({references:[],complete:true,pagesRead:2,note:''}),match:async()=>({doiList:['10.9000/first',null,'10.9000/second'],verified:2,conflicts:0,unmatchedApiDois:[],candidateCount:2})}).fetchEdges(identity,'references',{depth:1,maxEdges:100},createMockJobContext());
 assert.equal(stored.referenceOrderConfirmed,true);assert.deepEqual(stored.referenceDoiList,['10.9000/first',null,'10.9000/second']);assert.equal(stored.counts[0]?.provider,'pdf-reference-order');assert.ok(stored.counts.some(c=>c.provider==='stub'));assert.match(result.note??'',/留空 1/);
});

test('来源在前一条目全部暂停后，下一条目仍按列检查并处理*；刷新PDF元数据',async()=>{
 const f=setup({items:[seedItem({fields:{DOI:'10.9000/item1'}}),seedItem({itemKey:'ITEM0002',fields:{DOI:'10.9000/item2'}})]}),mock=createMockServices();let stored=graph(),reads=0,baseCalls=0;
 const first={libraryId:1,itemKey:'ITEM0001'},second={libraryId:1,itemKey:'ITEM0002'};
 f.storage.readCitationSummary=async(id,direction)=>{const target=id.item?.itemKey==='ITEM0002';return succeeded({identity:id,direction,counts:target?stored.counts:[],coverage:stored.coverage,schemaVersion:'1.3.7',count:target?(direction==='references'?3:0):null,edgeCount:2,pending:!target,referenceOrderConfirmed:target?stored.referenceOrderConfirmed:false},fixtureProvenance())};
 f.storage.appendCitationPage=async()=>{throw Error('接口服务声明已保存，不应重复写页')};f.storage.readCitationGraph=async()=>succeeded(stored,fixtureProvenance());f.storage.writeCitationGraph=async v=>{stored=v;return succeeded({status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null},fixtureProvenance())};
 mock.services.citations.fetchEdges=async(id,direction)=>{baseCalls++;return succeeded({identity:id,direction,edges:[],coverage:[],budgetReached:false,sourcesPaused:true,provenance:{...fixtureProvenance(),method:'api+checkpoint'}},fixtureProvenance())};
 const gateway:FulltextGateway={listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},contentType:'application/pdf',fileExists:true}],getFileResolvers:async()=>[],addFileFromURLs:async()=>null,extractPdfText:async()=>{reads++;return{text,totalPages:2,extractedPages:2}}};
 const ordered=withPdfReferenceOrder(mock.services.citations,f.storage,gateway);
 const controller=createScanController({fetchCitationEdges:mock.services.citations.fetchEdges,orderReferenceList:ordered.fetchEdges,services:{...mock.services,storage:f.storage,identity:f.identity,citations:ordered},initialScope:{mode:'selected_items',items:[first,second],collection:null},initialFields:{abstract:false,fulltext:false,citations:true,metrics:false,affiliation:false,columns:{referenceOrder:true}},localFacts:{'1/ITEM0001':{hasFulltext:false},'1/ITEM0002':{hasFulltext:false}},refreshLocalFacts:async()=>({hasFulltext:true})});
 await controller.refreshLocal();await controller.fillGaps();assert.equal(reads,1);assert.equal(baseCalls,2);assert.equal(stored.referenceOrderConfirmed,true);assert.equal(controller.state.summary?.items.length,2);controller.dispose();
});

test('PDF身份不匹配时不调用匹配API，也不写缓存',async()=>{
 const f=setup(),mock=createMockServices();let matches=0,writes=0;
 f.storage.readCitationSummary=async()=>succeeded({identity,direction:'references',counts:graph().counts,coverage:graph().coverage,schemaVersion:'1.3.7',count:3,edgeCount:2,pending:false,referenceOrderConfirmed:false},fixtureProvenance());
 f.storage.writeCitationGraph=async()=>{writes++;throw Error('不得写入')};
 const gateway:FulltextGateway={listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},contentType:'application/pdf',fileExists:true}],getFileResolvers:async()=>[],addFileFromURLs:async()=>null,extractPdfText:async()=>null};
 const result=await withPdfReferenceOrder(mock.services.citations,f.storage,gateway,{readLayout:async()=>({references:[],complete:true,pagesRead:2,note:'',identityMatched:false,identityNote:'PDF 身份无法核实'}),match:async()=>{matches++;throw Error('不得查询')}}).fetchEdges(identity,'references',{depth:1,maxEdges:100},createMockJobContext());
 assert.equal(matches,0);assert.equal(writes,0);assert.match(result.note??'',/身份无法核实/);
});

test('PDF有连续编号但已有DOI一个都未定位时，不改原数量与排序，不得误标为已确认',async()=>{
 const f=setup(),mock=createMockServices();let stored=graph();const before=JSON.stringify(stored);
 f.storage.readCitationSummary=async()=>succeeded({identity,direction:'references',counts:stored.counts,coverage:stored.coverage,schemaVersion:'1.3.8',count:3,edgeCount:2,pending:false,referenceOrderConfirmed:stored.referenceOrderConfirmed},fixtureProvenance());
 f.storage.readCitationGraph=async()=>succeeded(stored,fixtureProvenance());f.storage.writeCitationGraph=async value=>{stored=value;return succeeded({status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null},fixtureProvenance())};
 const gateway={listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},fileExists:true,contentType:'application/pdf'}]} as unknown as FulltextGateway;
 const result=await withPdfReferenceOrder(mock.services.citations,f.storage,gateway,{readLayout:async()=>({references:[],complete:true,pagesRead:1,note:''}),match:async()=>({doiList:[null,null,null],verified:0,conflicts:0,unmatchedApiDois:[],candidateCount:2})}).fetchEdges(identity,'references',{depth:1,maxEdges:100},createMockJobContext());
 assert.equal(stored.referenceOrderConfirmed,false);assert.equal(JSON.stringify(stored),before);assert.match(result.note??'',/均未定位.*保留 🟨/);
});
test('只识别一个假编号但已有多个DOI时，不查询API且不覆盖缓存数量',async()=>{
 const f=setup(),mock=createMockServices();let matches=0,writes=0;
 f.storage.readCitationSummary=async()=>succeeded({identity,direction:'references',counts:graph().counts,coverage:graph().coverage,schemaVersion:'1.3.8',count:3,edgeCount:2,pending:false,referenceOrderConfirmed:false},fixtureProvenance());
 f.storage.readCitationGraph=async()=>succeeded(graph(),fixtureProvenance());f.storage.writeCitationGraph=async()=>{writes++;throw Error('不得写入')};
 const gateway={listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},fileExists:true,contentType:'application/pdf'}]}as unknown as FulltextGateway;
 const result=await withPdfReferenceOrder(mock.services.citations,f.storage,gateway,{readLayout:async()=>({references:[{number:1,text:', 16.',dois:[]}],complete:true,pagesRead:1,note:''}),match:async()=>{matches++;throw Error('不得查询')}}).fetchEdges(identity,'references',{depth:1,maxEdges:100},createMockJobContext());assert.equal(matches,0);assert.equal(writes,0);assert.match(result.note??'',/少于已保存/);
});

test('只勾参考文献排序列时，本轮抓到0条且限流的来源不阻塞排序入口',async()=>{
 const f=setup({items:[seedItem({fields:{DOI:'10.9000/item1'}})]}),mock=createMockServices();
 const ref=identity.item!;const coverage=[
  {provider:'openalex',cursor:null,fetched:3,exhausted:true,truncatedReason:null},
  {provider:'semantic_scholar',cursor:null,fetched:0,exhausted:false,truncatedReason:'来源处于限流等待，保留断点'},
 ];
 let ordered=0;
 f.storage.readCitationSummary=async(id,direction)=>succeeded({identity:id,direction,counts:graph().counts,coverage,schemaVersion:'1.3.8',count:3,edgeCount:2,pending:true,referenceOrderConfirmed:false},fixtureProvenance());
 const controller=createScanController({
  services:{...mock.services,storage:f.storage,identity:f.identity},
  orderReferenceList:async(id,direction)=>{ordered++;return succeeded({identity:id,direction,edges:[],coverage,budgetReached:false,provenance:fixtureProvenance()},fixtureProvenance());},
  initialScope:{mode:'selected_items',items:[ref],collection:null},
  initialFields:{abstract:false,fulltext:false,metrics:false,affiliation:false,citations:true,columns:{citing:false,referenced:false,referenceOrder:true}},
  localFacts:{[`${ref.libraryId}/${ref.itemKey}`]:{hasFulltext:true}},
 });
 await controller.refreshLocal();
 await controller.fillGaps();
 assert.equal(ordered,1,'排序入口不应被本轮0条限流来源拦截');
 controller.dispose();
});
