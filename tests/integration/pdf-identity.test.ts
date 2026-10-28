import test from 'node:test';import assert from 'node:assert/strict';
import {createPdfMismatchHandler,createPdfIdentityWorkflow} from '../../src/app/adapters/pdf-identity.js';
import {createMockServices,createMockJobContext,fixtureIdentity,fixtureItemRef,fixtureProvenance} from '../../src/contracts/mocks/index.js';
import {succeeded} from '../../src/contracts/results.js';import type {RuntimeZotero} from '../../src/app/runtime.js';import type {FulltextGateway} from '../../src/modules/fulltext/index.js';
import {createPdfIssueStore} from '../../src/app/adapters/pdf-issues.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';

test('检测异常只保存标记；重开仍可见，只有菜单确认才拆分且失效记录不执行',async()=>{
 const mock=createMockServices(),ctx=createMockJobContext(),ref=fixtureItemRef(),id=fixtureIdentity({item:ref,title:'Original article title'});
 const prefs=createMemoryPrefAccess(),issues=createPdfIssueStore(prefs);let confirms=0,writes=0,choice=false,parentID=2;
 const parent={id:2,getField:(field:string)=>field==='title'?id.title:id.doi};
 const zotero={getMainWindow:()=>({confirm:()=>{confirms++;return choice}}),Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PDF'?{parentID,fileExists:async()=>true}:parent}} as unknown as RuntimeZotero;
 mock.services.storage.resolveIdentity=async()=>succeeded(id,fixtureProvenance());
 mock.services.storage.splitMismatchedPdf=async()=>{writes++;parentID=3;return succeeded(fixtureItemRef({itemKey:'NEWPDF'}),fixtureProvenance())};
 await createPdfMismatchHandler(zotero,mock.services.storage,issues)({libraryId:1,itemKey:'PDF'},id,'Other PDF paper title',null,ctx);
 assert.equal(confirms,0);assert.equal(writes,0);
 const reopened=createPdfIssueStore(prefs);assert.equal(reopened.read(ref)?.pdfTitle,'Other PDF paper title');
 const flow=createPdfIdentityWorkflow(zotero,mock.services.storage,{} as FulltextGateway,async()=>{throw Error('菜单不应读取全文')},reopened);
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
