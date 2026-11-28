import assert from 'node:assert/strict';import test from 'node:test';
import {createScanController} from '../../src/ui/scan-controller.js';
import {createMockServices} from '../../src/contracts/mocks/index.js';
import {fixtureIdentity,fixtureProvenance} from '../../src/contracts/mocks/fixtures.js';
import {succeeded} from '../../src/contracts/results.js';
import {createFieldSelection} from '../../src/ui/types.js';
const ref=(itemKey:string)=>({libraryId:1,itemKey});
const fulltextOnly=()=>createFieldSelection({abstract:false,fulltext:true,citations:false,metrics:false,affiliation:false});
/** 补全的全文列只做本地检测：任何来源查询或正文抽取都视为越界。 */
function mock(){
 let queries=0;
 const built=createMockServices({
  identity:{resolve:async item=>succeeded(fixtureIdentity({item}),fixtureProvenance()),resolveJournal:async()=>succeeded(fixtureIdentity().journal,fixtureProvenance())},
  fulltext:{findFulltext:async()=>{queries++;throw Error('补全不得查询全文来源')},extractText:async()=>{throw Error('补全不得读取 PDF 正文')}},
 });
 return{services:built.services,queries:()=>queries};
}
test('勾选全文只检测本地 PDF：页数、匹配状态来自本地，不查询来源也不下载',async()=>{
 const m=mock();
 const controller=createScanController({
  services:m.services,
  initialScope:{mode:'selected_items',items:[ref('A')],collection:null},
  initialFields:fulltextOnly(),
  refreshLocalFacts:async()=>({hasFulltext:true,fulltextPages:12,hasPdfRecord:true}),
  readPdfVerified:async()=>true,
 });
 await controller.refreshLocal();await controller.fillGaps();
 const row=controller.state.rows[0]!;
 assert.equal(row.localFulltext,true);
 assert.equal(row.localFulltextPages,12);
 assert.equal(row.pdfVerified,true);
 assert.match(row.fieldMessages?.fulltext??'',/12 页/);
 assert.match(row.fieldMessages?.fulltext??'',/题名\/DOI 已核对一致/);
 assert.equal(m.queries(),0,'补全不得查询全文来源');
 assert.equal(controller.state.summary?.written,0);
 assert.equal(controller.state.summary?.failed,0);
});
test('本地没有 PDF 时只标注缺失并指向右键「查找全文」，不自动下载',async()=>{
 const m=mock();
 const controller=createScanController({
  services:m.services,
  initialScope:{mode:'selected_items',items:[ref('A'),ref('B')],collection:null},
  initialFields:fulltextOnly(),
  refreshLocalFacts:async()=>({hasFulltext:false,fulltextPages:null,hasPdfRecord:false}),
 });
 await controller.refreshLocal();await controller.fillGaps();
 const row=controller.state.rows[0]!;
 assert.equal(row.localFulltext,false);
 assert.match(row.fieldMessages?.fulltext??'',/本地没有 PDF/);
 assert.match(row.fieldMessages?.fulltext??'',/右键/);
 assert.equal(m.queries(),0);
 assert.equal(controller.state.phase,'completed');
 assert.equal(controller.state.summary?.failed,0,'缺 PDF 不是失败');
});
test('有 PDF 附件记录但文件未同步：标注当前不可用，不取回也不下载',async()=>{
 const m=mock();
 const controller=createScanController({
  services:m.services,
  initialScope:{mode:'selected_items',items:[ref('CLOUD')],collection:null},
  initialFields:fulltextOnly(),
  refreshLocalFacts:async()=>({hasFulltext:false,fulltextPages:null,hasPdfRecord:true}),
 });
 await controller.refreshLocal();await controller.fillGaps();
 const row=controller.state.rows[0]!;
 assert.match(row.fieldMessages?.fulltext??'',/未同步/);
 assert.equal(m.queries(),0);
});
test('题名/DOI 不符时在同一检测里提示待确认，不重复读 PDF',async()=>{
 const m=mock();
 const issue={attachment:{libraryId:1,itemKey:'PDF'},itemTitle:'条目题名',itemDoi:'10.1000/a',pdfTitle:'另一篇题名',pdfDoi:null,checkedAt:'2026-11-28T00:00:00Z'};
 const controller=createScanController({
  services:m.services,
  initialScope:{mode:'selected_items',items:[ref('A')],collection:null},
  initialFields:fulltextOnly(),
  refreshLocalFacts:async()=>({hasFulltext:true,fulltextPages:9,hasPdfRecord:true}),
  readPdfIssue:async()=>issue,
 });
 await controller.refreshLocal();await controller.fillGaps();
 const row=controller.state.rows[0]!;
 assert.equal(row.pdfIssue?.pdfTitle,'另一篇题名');
 assert.match(row.fieldMessages?.fulltext??'',/不符/);
 assert.match(row.fieldMessages?.fulltext??'',/待确认/);
});
test('停止补全后不再检测后续条目',async()=>{
 const m=mock();
 let started!:()=>void;const waiting=new Promise<void>(resolve=>{started=resolve});
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve});
 let checks=0;
 const controller=createScanController({
  services:m.services,
  initialScope:{mode:'selected_items',items:[ref('A'),ref('B')],collection:null},
  initialFields:fulltextOnly(),
  refreshLocalFacts:async()=>({hasFulltext:true,fulltextPages:3,hasPdfRecord:true}),
  // refreshLocal 只读已有核对记录；只有补全运行中的检测才在这里挂起。
  readPdfIssue:async()=>{if(controller.state.phase!=='running')return null;checks+=1;started();await gate;return null},
 });
 await controller.refreshLocal();
 const running=controller.fillGaps();
 await waiting;
 controller.cancel();
 release();
 await running;
 assert.equal(checks,1,'第二篇不再检测');
 assert.equal(controller.state.phase,'cancelled');
});

test('另有损坏 PDF 时在检测说明里标出，不影响主 PDF 的页数与匹配',async()=>{
 const m=mock();
 const controller=createScanController({
  services:m.services,
  initialScope:{mode:'selected_items',items:[ref('A')],collection:null},
  initialFields:fulltextOnly(),
  refreshLocalFacts:async()=>({hasFulltext:true,fulltextPages:7,hasPdfRecord:true,damagedPdfCount:1,damagedPdfNames:['si.pdf']}),
  readPdfVerified:async()=>true,
 });
 await controller.refreshLocal();await controller.fillGaps();
 const message=controller.state.rows[0]!.fieldMessages?.fulltext??'';
 assert.match(message,/7 页/);
 assert.match(message,/损坏/);
 assert.match(message,/si\.pdf/);
});

test('未勾选全文时补全上下文带 skipPdfIdentity，其他列不得触发 PDF 比对',async()=>{
 const m=mock();
 let seen:boolean|undefined;
 m.services.abstract.findAbstract=async(_identity:unknown,ctx:{skipPdfIdentity?:boolean})=>{seen=ctx.skipPdfIdentity;return{status:'not_found',value:null,provenance:null,error:null,attempts:[],note:null} as never};
 const controller=createScanController({
  services:m.services,
  initialScope:{mode:'selected_items',items:[ref('A')],collection:null},
  initialFields:createFieldSelection({abstract:true,keywords:false,fulltext:false,citations:false,metrics:false,affiliation:false}),
 });
 await controller.refreshLocal();await controller.fillGaps();
 assert.equal(seen,true,'没勾全文时服务层必须收到 skipPdfIdentity');
 assert.equal(m.queries(),0);
});
