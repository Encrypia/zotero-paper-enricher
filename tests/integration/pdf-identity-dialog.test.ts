import test from 'node:test';import assert from 'node:assert/strict';
import {createPdfIdentityPrompt} from '../../src/app/adapters/pdf-identity-dialog.js';
import {createMockJobContext} from '../../src/contracts/mocks/index.js';
import type {RuntimeZotero} from '../../src/app/runtime.js';
const issue={attachment:{libraryId:1,itemKey:'PDF'},itemTitle:'Original title',itemDoi:null,pdfTitle:'Different PDF title',pdfDoi:null,checkedAt:'2026-10-29'};
test('非模态比较窗口可打开PDF，三个选择、关窗与停止均只返回一次',async()=>{
 for(const action of ['split','match','unknown','delete','defer','close','abort']as const){
  let args:{issue:typeof issue;choose(value:string):void;openPdf():Promise<void>}|undefined,closes=0,opened=0;const events=new Map<string,(event?:{target?:{URL?:string}})=>void>(),ctx=createMockJobContext();
  const zotero={Items:{getByLibraryAndKeyAsync:async()=>({id:8})},getMainWindow:()=>({ZoteroPane:{viewAttachment:async(ids:number[])=>{assert.deepEqual(ids,[8]);opened++;}},openDialog:(url:string,_name:string,features:string,value:typeof args)=>{assert.match(url,/pdf-identity.xhtml/);assert.doesNotMatch(features,/modal/);args=value;return{close(){closes++;events.get('unload')?.()},addEventListener(type:string,fn:(event?:{target?:{URL?:string}})=>void){events.set(type,fn)}}}})}as unknown as RuntimeZotero;
  const pending=createPdfIdentityPrompt(zotero)(issue,ctx);assert.ok(args);events.get('unload')!({target:{URL:'about:blank'}});assert.equal(closes,0);assert.equal(args.issue.itemTitle,issue.itemTitle);await args.openPdf();assert.equal(opened,1);
  if(action==='close')events.get('unload')!();else if(action==='abort')ctx.cancel();else args.choose(action);
  assert.equal(await pending,action==='close'?'defer':action==='abort'?'unknown':action);assert.equal(closes,1);args.choose('split');assert.equal(closes,1);
 }
});

test('PDF标题文本框的输入随选择回传，原问题记录不被直接修改',async()=>{
 let args:{choose(choice:string,title:string):void}|undefined;
 const zotero={getMainWindow:()=>({openDialog:(_url:string,_name:string,_features:string,value:typeof args)=>{args=value;return{close(){},addEventListener(){}}}})}as unknown as RuntimeZotero;
 const pending=createPdfIdentityPrompt(zotero)(issue,createMockJobContext());args!.choose('split','  Manually corrected article title  ');assert.deepEqual(await pending,{choice:'split',pdfTitle:'Manually corrected article title'});assert.equal(issue.pdfTitle,'Different PDF title');
});
