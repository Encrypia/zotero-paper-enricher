import assert from 'node:assert/strict';import test from 'node:test';
import {createScanController} from '../../src/ui/scan-controller.js';
import {createMockServices} from '../../src/contracts/mocks/index.js';
import {fixtureIdentity,fixtureProvenance} from '../../src/contracts/mocks/fixtures.js';
import {succeeded} from '../../src/contracts/results.js';
import {createProviderError} from '../../src/contracts/errors.js';
import {createFieldSelection} from '../../src/ui/types.js';
const ref=(itemKey:string)=>({libraryId:1,itemKey});
const onlyAbstract=()=>createFieldSelection({abstract:true,keywords:false,fulltext:false,citations:false,metrics:false,affiliation:false});
function mock(doi='10.1016/j.optcom.2010.03.002',title='Real article'){
 const built=createMockServices({
  identity:{resolve:async item=>succeeded(fixtureIdentity({item,doi,title}),fixtureProvenance()),resolveJournal:async()=>succeeded(fixtureIdentity().journal,fixtureProvenance())},
 });
 built.services.storage.resolveIdentity=async item=>succeeded(fixtureIdentity({item,doi,title}),fixtureProvenance());
 return built;
}
test('示例/测试 DOI：补全前跳过，不调用任何来源，汇总单列 DOI 无效',async()=>{
 const m=mock('10.1000/zoterotest','Connector API self-test item');
 const controller=createScanController({
  services:m.services,
  initialScope:{mode:'selected_items',items:[ref('K1')],collection:null},
  initialFields:onlyAbstract(),
  localFacts:{'1/K1':{hasFulltext:false,doi:'10.1000/zoterotest',title:'Connector API self-test item'}},
 });
 await controller.refreshLocal();
 assert.equal(controller.state.rows[0]!.identityIssue,'placeholder','打开窗口即标红');
 await controller.fillGaps();
 assert.equal(m.recorder.countOf('abstract','findAbstract'),0,'示例 DOI 不应发起摘要查询');
 assert.equal(m.recorder.countOf('storage','writeAbstract'),0);
 assert.equal(controller.state.rows[0]!.identityIssue,'placeholder');
 assert.equal(controller.state.summary?.invalidDoi,1);
 assert.equal(controller.state.summary?.failed,0);
 assert.match(controller.state.rows[0]!.fieldMessages?.abstract??'',/示例|测试/);
});
test('负缓存命中：直接跳过且不发请求；清除缓存返回条数',async()=>{
 const m=mock();
 const cleared:number[]=[];
 const controller=createScanController({
  services:m.services,
  initialScope:{mode:'selected_items',items:[ref('K1')],collection:null},
  initialFields:onlyAbstract(),
  localFacts:{'1/K1':{hasFulltext:false,doi:'10.1016/j.optcom.2010.03.002',title:'Real article'}},
  doiCache:{read:(doi)=>doi==='10.1016/j.optcom.2010.03.002',write:()=>{},clearAll:()=>{cleared.push(1);return 3;},size:()=>3},
 });
 await controller.refreshLocal();await controller.fillGaps();
 assert.equal(m.recorder.countOf('abstract','findAbstract'),0);
 assert.equal(controller.state.rows[0]!.identityIssue,'unresolvable');
 assert.equal(controller.state.summary?.invalidDoi,1);
 assert.equal(controller.clearDoiCache(),3);
 assert.deepEqual(cleared,[1]);
});
test('所有已尝试来源都 404 且没有写入：写负缓存，下一轮不再请求',async()=>{
 const m=mock();
 const error=createProviderError({message:'HTTP 404',status:404,provider:'crossref'});
 m.services.abstract.findAbstract=async()=>({status:'failed',value:null,provenance:null,error,attempts:[],note:null});
 const written:string[]=[];
 let cached=false;
 const controller=createScanController({
  services:m.services,
  initialScope:{mode:'selected_items',items:[ref('K1')],collection:null},
  initialFields:onlyAbstract(),
  localFacts:{'1/K1':{hasFulltext:false,doi:'10.1016/j.optcom.2010.03.002',title:'Real article'}},
  doiCache:{read:()=>cached,write:(doi)=>{written.push(doi);cached=true;},clearAll:()=>0,size:()=>0},
 });
 await controller.refreshLocal();await controller.fillGaps();
 assert.deepEqual(written,['10.1016/j.optcom.2010.03.002'],'全 404 后应写负缓存');
 assert.equal(controller.state.summary?.invalidDoi,0,'本轮是失败/未找到，不算 DOI 无效跳过');
});
