import test from 'node:test';import assert from 'node:assert/strict';
import {createScanController}from'../../src/ui/scan-controller.js';
import {SCAN_COLUMNS,createFieldSelection}from'../../src/ui/types.js';
import{createMockServices,createMockJobContext,fixtureIdentity,fixtureItemRef,fixtureProvenance}from'../../src/contracts/mocks/index.js';
import{succeeded}from'../../src/contracts/results.js';

function fixture(fetch:boolean,order:boolean,pendingInitially:boolean,finishFetch=true){
 const mock=createMockServices(),item=fixtureItemRef(),p=fixtureProvenance();let pending=pendingInitially,ordered=false;const events:string[]=[];
 mock.services.identity.resolve=async()=>succeeded(fixtureIdentity({item}),p);mock.services.storage.resolveIdentity=mock.services.identity.resolve;
 mock.services.storage.readCitationSummary=async(identity,direction)=>succeeded({identity,direction,count:direction==='references'?3:0,edgeCount:2,pending:direction==='references'&&pending,referenceOrderConfirmed:ordered,counts:[],coverage:[],schemaVersion:'1.3.8'},p);
 mock.services.citations.fetchEdges=async()=>{throw Error('必须走显式抓取或排序通道')};mock.services.citations.statistics=async()=>{throw Error('已有计数，不应查询统计')};
 const result=(identity:ReturnType<typeof fixtureIdentity>,direction:'references'|'citations')=>succeeded({identity,direction,edges:[],coverage:[],budgetReached:false,provenance:{...p,method:'api+checkpoint'}},p);
 const controller=createScanController({services:mock.services,initialScope:{mode:'selected_items',items:[item],collection:null},initialFields:createFieldSelection({abstract:false,fulltext:false,citations:true,metrics:false,affiliation:false,columns:Object.fromEntries(SCAN_COLUMNS.map(col=>[col.key,col.key==='referenced'?fetch:col.key==='referenceOrder'?order:false]))}),localFacts:{[item.libraryId+'/'+item.itemKey]:{hasFulltext:true}},createContext:(jobId,signal,reportProgress)=>createMockJobContext({jobId,signal,reportProgress}),
  verifyPdf:async()=>{events.push('verify');return{ok:true,message:'',hasPdf:true}},
  fetchCitationEdges:async(identity,direction)=>{events.push('fetch');if(finishFetch)pending=false;return result(identity,direction)},
  orderReferenceList:async(identity,direction)=>{assert.equal(pending,false,'不能在+未补齐时排序');events.push('order');ordered=true;return result(identity,direction)},
 });
 return{controller,events,isOrdered:()=>ordered};
}
test('只勾文献续抓DOI列表，不核验/读取PDF，不调用排序服务',async()=>{
 const f=fixture(true,false,true);await f.controller.refreshLocal();await f.controller.fillGaps();assert.deepEqual(f.events,['fetch']);assert.equal(f.isOrdered(),false);f.controller.dispose();
});
test('只勾排序且文献已齐，只核验PDF和排序，不补抓关系或查询统计',async()=>{
 const f=fixture(false,true,false);await f.controller.refreshLocal();await f.controller.fillGaps();assert.deepEqual(f.events,['verify','order']);assert.equal(f.isOrdered(),true);f.controller.dispose();
});
test('只勾排序但带+时，不读PDF、不自动补抓文献',async()=>{
 const f=fixture(false,true,true);await f.controller.refreshLocal();await f.controller.fillGaps();assert.deepEqual(f.events,[]);assert.match(f.controller.state.rows[0]?.fieldMessages?.citations??'',/先勾选文献/);f.controller.dispose();
});
test('两项都勾先续抓完成，再核验PDF排序；已有内容再次执行不重读',async()=>{
 const f=fixture(true,true,true);await f.controller.refreshLocal();await f.controller.fillGaps();assert.deepEqual(f.events,['fetch','verify','order']);await f.controller.fillGaps();assert.deepEqual(f.events,['fetch','verify','order']);f.controller.dispose();
});
test('两项都勾但本轮未补完+时，不进入PDF排序',async()=>{
 const f=fixture(true,true,true,false);await f.controller.refreshLocal();await f.controller.fillGaps();assert.deepEqual(f.events,['fetch']);assert.equal(f.isOrdered(),false);f.controller.dispose();
});
