import test from 'node:test';import assert from 'node:assert/strict';
import {createPdfVerificationRecorder,createPdfVerificationLookup,readPdfVerified,usablePdfTitle} from '../../src/app/adapters/pdf-verification.js';
import {createPdfIssueStore} from '../../src/app/adapters/pdf-issues.js';import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {fixtureIdentity,fixtureItemRef,createMockJobContext} from '../../src/contracts/mocks/index.js';import type {RuntimeZotero} from '../../src/app/runtime.js';
test('PDF 默认未确认，确认结果重开仍有效；文件或条目身份变更恢复未确认',async()=>{
 const prefs=createMemoryPrefAccess(),store=createPdfIssueStore(prefs),ref=fixtureItemRef(),attachment={libraryId:1,itemKey:'PDF'},ctx=createMockJobContext(),identity=fixtureIdentity({item:ref,title:'Actual article title'});let time=1000,title=identity.title;
 const pdf={libraryID:1,key:'PDF',attachmentContentType:'application/pdf',fileExists:async()=>true,get attachmentModificationTime(){return Promise.resolve(time)}};
 const parent={getField:(field:string)=>field==='title'?title:identity.doi,getAttachments:()=>[3]};
 const zotero={Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PDF'?pdf:parent,getAsync:async()=>pdf}} as unknown as RuntimeZotero;
 assert.equal(await readPdfVerified(zotero,store,ref),false);const save=createPdfVerificationRecorder(zotero,store);await save(attachment,identity,ctx);
 assert.equal(await readPdfVerified(zotero,createPdfIssueStore(prefs),ref),true);
 const lookup=createPdfVerificationLookup(zotero,store);assert.equal(await lookup(attachment,identity),true);assert.equal(await lookup({libraryId:1,itemKey:'OTHERPDF'},identity),false);assert.equal(await lookup(attachment,{...identity,title:'Stale title'}),false);
 time++;assert.equal(await readPdfVerified(zotero,store,ref),false);await save(attachment,identity,ctx);title='Changed title';assert.equal(await readPdfVerified(zotero,store,ref),false);
 ctx.cancel();await save(attachment,identity,ctx);assert.equal(store.readVerified?.(ref),null);
});
test('排版文件名和编辑器默认题名不能作为拆分目标',()=>{
 assert.equal(usablePdfTitle('6165 doc.indd'),false);assert.equal(usablePdfTitle('Microsoft Word - article.docx'),false);assert.equal(usablePdfTitle('Untitled'),false);assert.equal(usablePdfTitle('Surface-plasmon microscopy'),true);
});

test('核实记录绑定具体附件：不是第一份 PDF 也能确认，附件文件消失后失效',async()=>{
 const prefs=createMemoryPrefAccess(),store=createPdfIssueStore(prefs),ref=fixtureItemRef(),ctx=createMockJobContext(),identity=fixtureIdentity({item:ref,title:'Actual article title'});
 let pdfBExists=true;
 const pdfA={id:1,key:'PDFA',libraryID:1,parentID:1,attachmentContentType:'application/pdf',fileExists:async()=>true};
 const pdfB={id:2,key:'PDFB',libraryID:1,parentID:1,attachmentContentType:'application/pdf',fileExists:async()=>pdfBExists,get attachmentModificationTime(){return Promise.resolve(1000)}};
 const parent={id:1,key:ref.itemKey,libraryID:1,getField:(field:string)=>field==='title'?identity.title:identity.doi,getAttachments:()=>[1,2]};
 const zotero={Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PDFA'?pdfA:key==='PDFB'?pdfB:parent,getAsync:async(id:number)=>id===1?pdfA:pdfB}}as unknown as RuntimeZotero;
 await createPdfVerificationRecorder(zotero,store)({libraryId:1,itemKey:'PDFB'},identity,ctx);
 assert.equal(await readPdfVerified(zotero,store,ref),true,'第二份 PDF 的核实记录应有效');
 pdfBExists=false;
 assert.equal(await readPdfVerified(zotero,store,ref),false,'记录绑定的附件文件消失后应失效');
});
