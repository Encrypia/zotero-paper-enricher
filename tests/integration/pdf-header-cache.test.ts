import test from 'node:test';import assert from 'node:assert/strict';
import {createPdfReferenceLayoutSource} from '../../src/app/adapters/pdf-reference-layout.js';
import {fixtureIdentity,createMockJobContext} from '../../src/contracts/mocks/index.js';
import type {RuntimeZotero} from '../../src/app/runtime.js';
test('先核对首页再解析参考文献，同一信号的首页缓存不能覆盖完整解析结果',async()=>{
 const id=fixtureIdentity({title:'A complete scientific article title'}),ctx=createMockJobContext();let time=1000,verified=0;
 const reference={number:1,text:'An example reference',dois:[]};
 class Worker {
  onmessage:((event:{data:unknown})=>void)|null=null;onerror=null;
  postMessage(message:{id:number;method:string}){const value=message.method==='page'?[{text:'References',top:300,left:40,right:100,page:0,width:600,height:10,bottom:290}]:{references:[reference],complete:true,pagesRead:1,note:'编号连续'};queueMicrotask(()=>this.onmessage?.({data:{id:message.id,value}}));}
  terminate(){}
 }
 const browser={setAttribute(){},contentWindow:{wrappedJSObject:{createReader(){}}},remove(){}};
 const viewer={PDFViewerApplication:{pagesCount:1},eval:async(code:string)=>code.includes('getMetadata')?{title:id.title}:{}};
 const zotero={Items:{getByLibraryAndKeyAsync:async()=>({id:7,fileExists:async()=>true,get attachmentModificationTime(){return Promise.resolve(time)}})},getMainWindow:()=>({ChromeWorker:Worker,document:{createXULElement:()=>browser,documentElement:{appendChild(){}}}}),Reader:{openPreview:async()=>({_open:async()=>{},uninit(){},_internalReader:{_primaryView:{_iframeWindow:viewer}}})}} as unknown as RuntimeZotero;
 const source=createPdfReferenceLayoutSource(zotero,undefined,undefined,async()=>{verified++});
 const header=await source({libraryId:1,itemKey:'PDF'},ctx,id,true);assert.equal(header.identityMatched,true);assert.equal(header.complete,false);
 const full=await source({libraryId:1,itemKey:'PDF'},ctx,id);assert.equal(full.complete,true);assert.deepEqual(full.references,[reference]);assert.equal(full.note,'编号连续');assert.equal(verified,1);
 time++;await source({libraryId:1,itemKey:'PDF'},ctx,id,true);assert.equal(verified,2,'文件修改后同一任务也重新核对');
});

test('已保存确认的PDF跨任务不打开首页，参考文献仍可提取且不重复核对题名',async()=>{
 const identity=fixtureIdentity({title:'An already verified scientific article'});let opens=0,metadata=0,pages=0,rechecks=0;
 class Worker{onmessage:((event:{data:unknown})=>void)|null=null;onerror=null;postMessage(m:{id:number;method:string}){queueMicrotask(()=>this.onmessage?.({data:{id:m.id,value:m.method==='page'?[{text:'References'}]:{references:[{number:1,text:'Reference',dois:[]}],complete:true,pagesRead:1,note:'连续编号'}}}))}terminate(){}}
 const browser={setAttribute(){},contentWindow:{wrappedJSObject:{createReader(){}}},remove(){}};
 const viewer={PDFViewerApplication:{pagesCount:1},eval:async(code:string)=>{if(code.includes('getMetadata')){metadata++;return{title:identity.title}}pages++;return{}}};
 const zotero={Items:{getByLibraryAndKeyAsync:async()=>({id:9,fileExists:async()=>true,attachmentModificationTime:Promise.resolve(1000)})},getMainWindow:()=>({ChromeWorker:Worker,document:{createXULElement:()=>browser,documentElement:{appendChild(){}}}}),Reader:{openPreview:async()=>{opens++;return{_open:async()=>{},uninit(){},_internalReader:{_primaryView:{_iframeWindow:viewer}}}}}}as unknown as RuntimeZotero;
 const source=createPdfReferenceLayoutSource(zotero,undefined,undefined,async()=>{rechecks++},async()=>true),attachment={libraryId:1,itemKey:'PDF'};
 for(let i=0;i<2;i++){const result=await source(attachment,createMockJobContext(),identity,true);assert.equal(result.identityMatched,true);assert.equal(result.pagesRead,0);}
 assert.equal(opens,0);assert.equal(metadata,0);assert.equal(pages,0);
 const layout=await source(attachment,createMockJobContext(),identity);assert.equal(layout.complete,true);assert.equal(layout.references.length,1);assert.equal(opens,1);assert.equal(pages,1,'只读取参考文献页');assert.equal(metadata,0);assert.equal(rechecks,0);
 const cancelled=createMockJobContext(),cancelSource=createPdfReferenceLayoutSource(zotero,undefined,undefined,undefined,async()=>{cancelled.cancel();return true});await assert.rejects(cancelSource(attachment,cancelled,identity,true),error=>(error as Error).name==='TaskCancelledError');assert.equal(opens,1);
});


test('同一任务人工确认后，旧的首页错配缓存不再阻止参考文献读取',async()=>{
 const id=fixtureIdentity({title:'Original article title'}),ctx=createMockJobContext();let trusted=false,opens=0,metadata=0;
 class Worker{onmessage:((event:{data:unknown})=>void)|null=null;onerror=null;postMessage(m:{id:number;method:string}){queueMicrotask(()=>this.onmessage?.({data:{id:m.id,value:m.method==='page'?[{text:'References'}]:{references:[{number:1,text:'A reference',dois:[]}],complete:true,pagesRead:1,note:'编号连续'}}}))}terminate(){}}
 const browser={setAttribute(){},contentWindow:{wrappedJSObject:{createReader(){}}},remove(){}};
 const viewer={PDFViewerApplication:{pagesCount:1},eval:async(code:string)=>{if(code.includes('getMetadata')){metadata++;return{title:'An entirely different paper'}}return{}}};
 const zotero={Items:{getByLibraryAndKeyAsync:async()=>({id:9,fileExists:async()=>true,attachmentModificationTime:Promise.resolve(1000)})},getMainWindow:()=>({ChromeWorker:Worker,document:{createXULElement:()=>browser,documentElement:{appendChild(){}}}}),Reader:{openPreview:async()=>{opens++;return{_open:async()=>{},uninit(){},_internalReader:{_primaryView:{_iframeWindow:viewer}}}}}}as unknown as RuntimeZotero;
 const source=createPdfReferenceLayoutSource(zotero,undefined,undefined,undefined,async()=>trusted),attachment={libraryId:1,itemKey:'PDF'};
 assert.equal((await source(attachment,ctx,id,true)).identityMatched,false);trusted=true;
 const result=await source(attachment,ctx,id);assert.equal(result.identityMatched,true);assert.equal(result.references.length,1);assert.equal(opens,2);assert.equal(metadata,1);
});
test('无标题但末页已有连续书目时只读末页，不反向扫描全部正文',async()=>{
 let pages=0,metadata=0;const references=[{number:1,text:'I. Newton, Opticks (1952).',dois:[]},{number:2,text:'F. Goos, Ann. Phys. 1, 333 (1947).',dois:[]}];
 class Worker{onmessage:((event:{data:unknown})=>void)|null=null;onerror=null;postMessage(m:{id:number;method:string}){queueMicrotask(()=>this.onmessage?.({data:{id:m.id,value:m.method==='page'?[{text:'1I. Newton, Opticks (1952).'}]:{references,complete:true,pagesRead:1,note:'编号连续'}}}))}terminate(){}}
 const browser={setAttribute(){},contentWindow:{wrappedJSObject:{createReader(){}}},remove(){}};
 const viewer={PDFViewerApplication:{pagesCount:20},eval:async(code:string)=>{if(code.includes('getMetadata'))metadata++;else pages++;return{}}};
 const zotero={Items:{getByLibraryAndKeyAsync:async()=>({id:9,fileExists:async()=>true,attachmentModificationTime:Promise.resolve(1000)})},getMainWindow:()=>({ChromeWorker:Worker,document:{createXULElement:()=>browser,documentElement:{appendChild(){}}}}),Reader:{openPreview:async()=>({_open:async()=>{},uninit(){},_internalReader:{_primaryView:{_iframeWindow:viewer}}})}}as unknown as RuntimeZotero;
 const source=createPdfReferenceLayoutSource(zotero,undefined,undefined,undefined,async()=>true),result=await source({libraryId:1,itemKey:'PDF'},createMockJobContext(),fixtureIdentity());assert.equal(result.complete,true);assert.equal(result.references.length,2);assert.equal(pages,1);assert.equal(metadata,0);
});
