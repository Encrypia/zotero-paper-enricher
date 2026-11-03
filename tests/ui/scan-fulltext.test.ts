import assert from 'node:assert/strict';import test from 'node:test';
import {createScanController} from '../../src/ui/scan-controller.js';
import {createMockServices} from '../../src/contracts/mocks/index.js';
import {fixtureIdentity,fixtureProvenance} from '../../src/contracts/mocks/fixtures.js';
import {succeeded} from '../../src/contracts/results.js';
import {createFieldSelection} from '../../src/ui/types.js';
const ref=(itemKey:string)=>({libraryId:1,itemKey});
function mock(){return createMockServices({identity:{resolve:async item=>succeeded(fixtureIdentity({item}),fixtureProvenance()),resolveJournal:async()=>succeeded(fixtureIdentity().journal,fixtureProvenance())},fulltext:{findFulltext:async()=>{throw Error('Must use institution download hook')},extractText:async()=>{throw Error('Must not extract PDF body')}}})}
test('勾选全文后仅下载缺PDF期刊，保留列表编号，刷新附件事实；不提取正文',async()=>{
 const services=mock().services,downloaded=new Set(['EXISTING']),calls:Array<{key:string;number:number}>=[];
 const controller=createScanController({services,initialScope:{mode:'selected_items',items:[ref('EXISTING'),ref('MISSING'),ref('THESIS')],collection:null},initialFields:createFieldSelection({abstract:false,fulltext:true,citations:false,metrics:false,affiliation:false}),supportsItem:async i=>i.itemKey!=='THESIS',refreshLocalFacts:async i=>({hasFulltext:downloaded.has(i.itemKey)}),ensureFulltext:async(i,_ctx,p)=>{calls.push({key:i.itemKey,number:p.number});downloaded.add(i.itemKey);return{ok:true,added:true,message:'PDF 已保存到原条目下'}}});
 await controller.refreshLocal();await controller.fillGaps();assert.deepEqual(calls,[{key:'MISSING',number:2}]);assert.equal(controller.state.rows.find(r=>r.item.itemKey==='MISSING')!.localFulltext,true);assert.equal(controller.state.summary?.items.find(i=>i.item.itemKey==='MISSING')?.status,'success');assert.equal(controller.state.summary?.written,1);
});
test('不勾选全文时不调用下载通道',async()=>{
 let calls=0;const controller=createScanController({services:mock().services,initialScope:{mode:'selected_items',items:[ref('A')],collection:null},initialFields:createFieldSelection({abstract:false,fulltext:false,citations:false,metrics:false,affiliation:false}),ensureFulltext:async()=>{calls++;return{ok:true,added:true,message:''}}});await controller.refreshLocal();await controller.fillGaps();assert.equal(calls,0);
});
test('停止补全中断等待下载，后续条目不再执行',async()=>{
 let started!:()=>void;const entered=new Promise<void>(r=>{started=r});let calls=0;
 const controller=createScanController({services:mock().services,initialScope:{mode:'selected_items',items:[ref('A'),ref('B')],collection:null},initialFields:createFieldSelection({abstract:false,fulltext:true,citations:false,metrics:false,affiliation:false}),ensureFulltext:async(_i,ctx)=>{calls++;started();return new Promise((_r,reject)=>ctx.signal.addEventListener('abort',()=>reject(Error('已停止')),{once:true}))}});
 await controller.refreshLocal();const run=controller.fillGaps();await entered;controller.cancel();await run;assert.equal(calls,1);assert.equal(controller.state.phase,'cancelled');
});
