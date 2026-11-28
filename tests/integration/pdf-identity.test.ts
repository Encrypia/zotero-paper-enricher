import test from 'node:test';import assert from 'node:assert/strict';
import {createPdfMismatchHandler,createPdfIdentityWorkflow} from '../../src/app/adapters/pdf-identity.js';
import {createMockServices,createMockJobContext,fixtureIdentity,fixtureItemRef,fixtureProvenance} from '../../src/contracts/mocks/index.js';
import {succeeded} from '../../src/contracts/results.js';import type {RuntimeZotero} from '../../src/app/runtime.js';import type {FulltextGateway} from '../../src/modules/fulltext/index.js';
import {createPdfIssueStore} from '../../src/app/adapters/pdf-issues.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';

test('异常保留且可重开菜单，三选确认后拆分，失效记录不执行',async()=>{
 const mock=createMockServices(),ctx=createMockJobContext(),ref=fixtureItemRef(),id=fixtureIdentity({item:ref,title:'Original article title'});
 const prefs=createMemoryPrefAccess(),issues=createPdfIssueStore(prefs);let confirms=0,writes=0,choice=false,parentID=2;
 const parent={id:2,getField:(field:string)=>field==='title'?id.title:id.doi};
 const zotero={getMainWindow:()=>({confirm:()=>{confirms++;return choice}}),Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PDF'?{parentID,fileExists:async()=>true}:parent}} as unknown as RuntimeZotero;
 mock.services.storage.resolveIdentity=async()=>succeeded(id,fixtureProvenance());
 mock.services.storage.splitMismatchedPdf=async()=>{writes++;parentID=3;return succeeded(fixtureItemRef({itemKey:'NEWPDF'}),fixtureProvenance())};
 await createPdfMismatchHandler(zotero,mock.services.storage,issues)({libraryId:1,itemKey:'PDF'},id,'Other PDF paper title',null,ctx);
 assert.equal(confirms,0);assert.equal(writes,0);
 const reopened=createPdfIssueStore(prefs);assert.equal(reopened.read(ref)?.pdfTitle,'Other PDF paper title');
 const flow=createPdfIdentityWorkflow(zotero,mock.services.storage,{} as FulltextGateway,async()=>{throw Error('菜单不应读取全文')},reopened,async()=>{confirms++;return choice?'split':'unknown'});
 assert.ok(await flow.readIssue(ref));assert.equal((await flow.resolveIssue(ref,ctx)).ok,false);assert.equal(writes,0);assert.ok(reopened.read(ref));
 choice=true;assert.equal((await flow.resolveIssue(ref,ctx)).ok,true);assert.equal(writes,1);assert.equal(reopened.read(ref),null);
 assert.equal((await flow.resolveIssue(ref,ctx)).ok,false);assert.equal(writes,1);assert.equal(confirms,2);
});
test('标题错配需要用户确认才能拆分，取消不写，窗口同时显示两个标题',async()=>{
 const mock=createMockServices();let confirms=0,writes=0,choice=false,message='';
 mock.services.storage.splitMismatchedPdf=async request=>{writes++;assert.equal(request.userConfirmed,true);assert.equal(request.pdfTitle,'Other PDF paper title');return succeeded(fixtureItemRef({itemKey:'NEWPDF'}),fixtureProvenance())};
 const zotero={getMainWindow:()=>({confirm:(s:string)=>{confirms++;message=s;return choice}})} as unknown as RuntimeZotero;
 const handler=createPdfMismatchHandler(zotero,mock.services.storage),ctx=createMockJobContext(),id=fixtureIdentity({item:fixtureItemRef(),title:'Original article title'});
 await handler({libraryId:1,itemKey:'PDF'},id,'Other PDF paper title',null,ctx);assert.equal(writes,0);assert.equal(confirms,1);assert.match(message,/Original article title/);assert.match(message,/Other PDF paper title/);
 choice=true;await handler({libraryId:1,itemKey:'PDF'},id,'Other PDF paper title',null,ctx);assert.equal(writes,1);
});
test('全文提取在标题核对失败时不会读取正文；通过后才读取',async()=>{
 const mock=createMockServices(),ctx=createMockJobContext(),ref=fixtureItemRef();let body=0,ok=false;
 mock.services.storage.resolveIdentity=async()=>succeeded(fixtureIdentity({item:ref}),fixtureProvenance());
 const zotero={Items:{getByLibraryAndKeyAsync:async()=>({parentID:2}),getAsync:async()=>({libraryID:ref.libraryId,key:ref.itemKey})}} as unknown as RuntimeZotero;
 const base:FulltextGateway={listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},fileExists:true,contentType:'application/pdf'}],getFileResolvers:async()=>[],addFileFromURLs:async()=>null,extractPdfText:async()=>{body++;return{text:'Full text',extractedPages:1,totalPages:1}}};
 const flow=createPdfIdentityWorkflow(zotero,mock.services.storage,base,async(_a,_ctx,_id,only)=>{assert.equal(only,true);return{references:[],complete:false,pagesRead:1,note:'',identityMatched:ok,identityNote:'Mismatch'}});
 assert.equal((await flow.verifyItem(ref,ctx)).ok,false);assert.equal(await flow.guardExtract({libraryId:1,itemKey:'PDF'},null,ctx),null);assert.equal(body,0);
 ok=true;await flow.guardExtract({libraryId:1,itemKey:'PDF'},null,ctx);assert.equal(body,1);
});


test('「PDF损坏」把附件移到回收站并清除待确认记录；文件仍在时报失败',async()=>{
 const mock=createMockServices(),ctx=createMockJobContext(),ref=fixtureItemRef(),attachment={libraryId:1,itemKey:'PDF'};
 const store=createPdfIssueStore(createMemoryPrefAccess());
 let trashed:string[]=[],exists=true,trashWorks=true;
 const pdf={id:3,key:'PDF',libraryID:1,parentID:2,attachmentContentType:'application/pdf',fileExists:async()=>exists,attachmentModificationTime:Promise.resolve(1000)};
 const parent={id:2,getAttachments:()=>[3],getField:(field:string)=>field==='title'?'Original article title':null};
 const zotero={Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PDF'?pdf:parent,getAsync:async()=>pdf,trashTx:async(ids:number[])=>{trashed.push(...ids.map(String));if(trashWorks)exists=false;}}}as unknown as RuntimeZotero;
 mock.services.storage.resolveIdentity=async()=>succeeded(fixtureIdentity({item:ref,title:'Original article title'}),fixtureProvenance());
 const base={listLocalAttachments:async()=>exists?[{attachment,fileExists:true,contentType:'application/pdf'}]:[]}as unknown as FulltextGateway;
 const flow=createPdfIdentityWorkflow(zotero,mock.services.storage,base,async()=>({references:[],complete:false,pagesRead:1,note:'',documentTitle:'Different PDF title',identityMatched:false}),store,async()=>'delete');
 const result=await flow.verifyItem(ref,ctx);
 assert.deepEqual(trashed,['3']);assert.equal(result.hasPdf,false);assert.match(result.message,/回收站/);
 assert.equal(store.read(ref),null);assert.equal(store.readVerified?.(ref),null);
 exists=true;trashWorks=false;
 assert.match((await flow.verifyItem(ref,ctx)).message,/手动删除/);assert.deepEqual(trashed,['3','3']);
});

test('待确认PDF：暂不清楚反复提示、人工符合持久去星、已确认不再读首页',async()=>{
 const mock=createMockServices(),ctx=createMockJobContext(),ref=fixtureItemRef(),attachment={libraryId:1,itemKey:'PDF'},identity=fixtureIdentity({item:ref,title:'Original article title'});
 const store=createPdfIssueStore(createMemoryPrefAccess());let reads=0,asks=0,choice:'match'|'unknown'='unknown';
 const pdf={id:3,key:'PDF',libraryID:1,parentID:2,attachmentContentType:'application/pdf',fileExists:async()=>true,attachmentModificationTime:Promise.resolve(1000)};
 const parent={id:2,getAttachments:()=>[3],getField:(field:string)=>field==='title'?identity.title:identity.doi};
 const zotero={Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PDF'?pdf:parent,getAsync:async()=>pdf}}as unknown as RuntimeZotero;
 mock.services.storage.resolveIdentity=async()=>succeeded(identity,fixtureProvenance());
 const base={listLocalAttachments:async()=>[{attachment,fileExists:true,contentType:'application/pdf'}]}as unknown as FulltextGateway;
 const flow=createPdfIdentityWorkflow(zotero,mock.services.storage,base,async()=>{reads++;return{references:[],complete:false,pagesRead:1,note:'',documentTitle:'Different PDF title',identityMatched:false}},store,async issue=>{asks++;assert.equal(issue.itemTitle,identity.title);return choice;});
 assert.equal((await flow.verifyItem(ref,ctx)).ok,false);assert.equal((await flow.verifyItem(ref,createMockJobContext())).ok,false);assert.equal(asks,2);assert.equal(store.readVerified?.(ref),null);
 choice='match';assert.equal((await flow.verifyItem(ref,ctx)).ok,true);assert.equal(asks,3);assert.ok(store.readVerified?.(ref));
 assert.equal((await flow.verifyItem(ref,createMockJobContext())).ok,true);assert.equal(asks,3);assert.equal(reads,3);
});
test('抓取错配弹窗明确拆分才移动PDF；取消任务不保存人工符合',async()=>{
 const mock=createMockServices(),ctx=createMockJobContext(),ref=fixtureItemRef(),attachment={libraryId:1,itemKey:'PDF'},id=fixtureIdentity({item:ref,title:'Original article title'});let parentID=2,writes=0;
 const pdf={id:3,parentID:2,fileExists:async()=>true,attachmentModificationTime:Promise.resolve(1000)};
 const parent={id:2,getField:(field:string)=>field==='title'?id.title:id.doi};
 const zotero={Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PDF'?{...pdf,parentID}:parent}}as unknown as RuntimeZotero;
 mock.services.storage.resolveIdentity=async()=>succeeded(id,fixtureProvenance());
 mock.services.storage.splitMismatchedPdf=async request=>{writes++;assert.equal(request.userConfirmed,true);parentID=4;return succeeded(fixtureItemRef({itemKey:'NEWPDF'}),fixtureProvenance())};
 const base={listLocalAttachments:async()=>parentID===2?[{attachment,fileExists:true,contentType:'application/pdf'}]:[]}as unknown as FulltextGateway;
 const read=async()=>({references:[],complete:false,pagesRead:1,note:'',documentTitle:'Different PDF title',identityMatched:false});
 const store=createPdfIssueStore(createMemoryPrefAccess());const flow=createPdfIdentityWorkflow(zotero,mock.services.storage,base,read,store,async()=>'split');
 const result=await flow.verifyItem(ref,ctx);assert.equal(result.ok,true);assert.equal(result.hasPdf,false);assert.equal(writes,1);assert.equal(store.read(ref),null);
 parentID=2;const cancelled=createMockJobContext();const cancelFlow=createPdfIdentityWorkflow(zotero,mock.services.storage,base,read,store,async()=>{cancelled.cancel();return'match'});
 await assert.rejects(cancelFlow.verifyItem(ref,cancelled),error=>(error as Error).name==='TaskCancelledError');assert.equal(store.readVerified?.(ref),null);assert.equal(writes,1);
});

test('解析无题名时可手动粘贴题名，拆分使用输入值而非空元数据',async()=>{
 const mock=createMockServices(),ctx=createMockJobContext(),ref=fixtureItemRef(),id=fixtureIdentity({item:ref,title:'Original article title'}),attachment={libraryId:1,itemKey:'PDF'};let attached=true,savedTitle='';
 const pdf={id:3,parentID:2,fileExists:async()=>true,attachmentModificationTime:Promise.resolve(100)};
 const parent={id:2,getField:(field:string)=>field==='title'?id.title:id.doi};
 const zotero={Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PDF'?pdf:parent}}as unknown as RuntimeZotero;
 mock.services.storage.resolveIdentity=async()=>succeeded(id,fixtureProvenance());mock.services.storage.splitMismatchedPdf=async request=>{savedTitle=request.pdfTitle;attached=false;return succeeded(fixtureItemRef({itemKey:'NEWPDF'}),fixtureProvenance())};
 const base={listLocalAttachments:async()=>attached?[{attachment,fileExists:true,contentType:'application/pdf'}]:[]}as unknown as FulltextGateway;
 const flow=createPdfIdentityWorkflow(zotero,mock.services.storage,base,async()=>({references:[],complete:false,pagesRead:1,note:'',identityMatched:false,documentTitle:''}),createPdfIssueStore(createMemoryPrefAccess()),async() => ({choice:'split',pdfTitle:'Manually copied actual PDF article title'}));
 const result=await flow.verifyItem(ref,ctx);assert.equal(result.ok,true);assert.equal(savedTitle,'Manually copied actual PDF article title');assert.equal(result.createdItems?.length,1);
});

test('多条 PDF：第一份不符时继续核对后面的，匹配的那份记为正文',async()=>{
 const mock=createMockServices(),ctx=createMockJobContext(),ref=fixtureItemRef(),id=fixtureIdentity({item:ref,title:'Original article title'});
 const store=createPdfIssueStore(createMemoryPrefAccess());const reads:string[]=[];
 mock.services.storage.resolveIdentity=async()=>succeeded(id,fixtureProvenance());
 const records=[
  {attachment:{libraryId:1,itemKey:'SI'},fileExists:true,contentType:'application/pdf'},
  {attachment:{libraryId:1,itemKey:'PDF'},fileExists:true,contentType:'application/pdf'},
 ];
 const base={listLocalAttachments:async()=>records}as unknown as FulltextGateway;
 const flow=createPdfIdentityWorkflow({}as RuntimeZotero,mock.services.storage,base,async attachment=>{
  reads.push(attachment.itemKey);
  return {references:[],complete:false,pagesRead:1,note:'',documentTitle:attachment.itemKey==='SI'?'Supplementary information':'Original article title',identityMatched:attachment.itemKey==='PDF'};
 },store);
 const result=await flow.verifyItem(ref,ctx);
 assert.equal(result.ok,true);
 assert.deepEqual(reads,['SI','PDF'],'第一份不符不应直接判失败，要继续核对第二份');
 assert.equal(store.read(ref),null,'匹配后不应留下待确认异常');
});

test('未勾选全文时（skipPdfIdentity）不比对身份，但仍可从本地 PDF 抽摘要',async()=>{
 const mock=createMockServices();
 let reads=0,extracts=0;
 const base={
  listLocalAttachments:async()=>[{attachment:{libraryId:1,itemKey:'PDF'},fileExists:true,contentType:'application/pdf'}],
  extractPdfText:async()=>{extracts++;return {text:'Local PDF abstract text',totalPages:1,extractedPages:1};},
 }as unknown as FulltextGateway;
 const zotero={Items:{getByLibraryAndKeyAsync:async()=>({deleted:false,attachmentContentType:'application/pdf',fileExists:async()=>true})}}as unknown as RuntimeZotero;
 const flow=createPdfIdentityWorkflow(zotero,mock.services.storage,base,async()=>{reads++;throw Error('不应读取首页做身份比对')});
 const ctx={...createMockJobContext(),skipPdfIdentity:true};
 const layer=await flow.guardExtract({libraryId:1,itemKey:'PDF'},3,ctx);
 assert.ok(layer,'未勾全文仍应允许本地 PDF 抽摘要');
 assert.equal(extracts,1);
 assert.equal(reads,0,'不应读取首页做身份比对');
});
