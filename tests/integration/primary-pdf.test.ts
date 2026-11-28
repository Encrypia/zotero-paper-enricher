import test from 'node:test';import assert from 'node:assert/strict';
import {orderedArticleAttachments,primaryLocalPdf} from '../../src/app/adapters/primary-pdf.js';
import {createZoteroFulltextGateway} from '../../src/app/adapters/fulltext-gateway.js';
import {inspectLocalItem} from '../../src/app/local-item-facts.js';
import {createPdfIssueStore} from '../../src/app/adapters/pdf-issues.js';import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {createPdfVerificationRecorder,readPdfVerified} from '../../src/app/adapters/pdf-verification.js';
import {createPdfIdentityWorkflow} from '../../src/app/adapters/pdf-identity.js';
import {createMockServices,createMockJobContext,fixtureIdentity,fixtureProvenance} from '../../src/contracts/mocks/index.js';
import {succeeded} from '../../src/contracts/results.js';
import type {RuntimeItem,RuntimeZotero} from '../../src/app/runtime.js';
function fixture(){
 const pdf=(id:number,title:string,filename:string)=>({id,key:'PDF'+id,libraryID:1,deleted:false,parentID:1,attachmentContentType:'application/pdf',attachmentFilename:filename,getField:()=>title,fileExists:async()=>true,attachmentModificationTime:Promise.resolve(100)});
 const files=[pdf(2,'Supplementary information','si.pdf'),pdf(3,'1-PEER REVIEW OF CAR.pdf','1-PEER REVIEW OF CAR.pdf'),pdf(4,'Full text','article.pdf'),pdf(5,'Additional material','s1.pdf')];
 const ref={libraryId:1,itemKey:'PARENT'},identity=fixtureIdentity({item:ref,title:'Main scientific article'});
 const parent={id:1,key:'PARENT',libraryID:1,itemType:'journalArticle',getAttachments:()=>[2,3,4,5],getBestAttachment:async()=>files[2],getField:(name:string)=>name==='title'?identity.title:name==='DOI'?identity.doi:'Journal'};
 const zotero={Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PARENT'?parent:files.find(file=>file.key===key),getAsync:async(id:number)=>files.find(file=>file.id===id)},Fulltext:{getPages:async(id:number)=>({total:id===4?8:1})}}as unknown as RuntimeZotero;
 return{zotero,parent,files,ref,identity};
}
test('四个PDF附件只取Zotero默认主论文，补充材料不进入核验和页数',async()=>{
 const f=fixture();assert.equal((await primaryLocalPdf(f.zotero,f.parent as unknown as RuntimeItem))?.key,'PDF4');
 assert.deepEqual((await orderedArticleAttachments(f.zotero,f.parent as unknown as RuntimeItem)).map(item=>item.key),['PDF4']);
 const gateway=createZoteroFulltextGateway(f.zotero);assert.deepEqual((await gateway.listLocalAttachments(f.ref)).map(item=>item.attachment.itemKey),['PDF4']);
 assert.equal((await inspectLocalItem(f.zotero,f.ref)).fulltextPages,8);
 const store=createPdfIssueStore(createMemoryPrefAccess()),ctx=createMockJobContext();await createPdfVerificationRecorder(f.zotero,store)({libraryId:1,itemKey:'PDF4'},f.identity,ctx);assert.equal(await readPdfVerified(f.zotero,store,f.ref),true);
 const mock=createMockServices();mock.services.storage.resolveIdentity=async()=>succeeded(f.identity,fixtureProvenance());let reads=0,asks=0;
 const flow=createPdfIdentityWorkflow(f.zotero,mock.services.storage,gateway,async()=>{reads++;throw Error('已确认主PDF不应再读')},store,async()=>{asks++;return'unknown'});
 assert.equal((await flow.verifyItem(f.ref,createMockJobContext())).ok,true);assert.equal(reads,0);assert.equal(asks,0);
});
test('没有默认附件接口时仍跳过明确的补充材料；只有补充材料不误作主论文',async()=>{
 const f=fixture();delete (f.parent as Partial<typeof f.parent>).getBestAttachment;
 assert.equal((await primaryLocalPdf(f.zotero,f.parent as unknown as RuntimeItem))?.key,'PDF4');f.parent.getAttachments=()=>[2,3,5];
 assert.equal(await primaryLocalPdf(f.zotero,f.parent as unknown as RuntimeItem),null);
});

test('补全检测会标出损坏的非主 PDF：0 字节或不是 PDF 头',async()=>{
 const pdf=(id:number,key:string,name:string)=>({id,key,libraryID:1,deleted:false,parentID:1,attachmentContentType:'application/pdf',attachmentFilename:key+'.pdf',getField:()=>name,getFilePath:()=>'/data/'+key+'.pdf',fileExists:async()=>true});
 const good=pdf(10,'GOOD','正文');
 const bad=pdf(11,'BAD','补充材料');
 const empty=pdf(12,'EMPTY','空白附件');
 const parent={id:1,key:'PARENT',libraryID:1,itemType:'journalArticle',getAttachments:()=>[10,11,12],getField:(field:string)=>field==='title'?'Main scientific article':field==='DOI'?'10.1000/main':'Journal'};
 const files=[good,bad,empty];
 const sizes:Record<string,number>={'/data/GOOD.pdf':1024,'/data/BAD.pdf':12,'/data/EMPTY.pdf':0};
 const heads:Record<string,string>={
  '/data/GOOD.pdf':'%PDF-1.7 body','/data/BAD.pdf':'<html>login</html>','/data/EMPTY.pdf':'',
 };
 const zotero={
  Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PARENT'?parent:files.find(file=>file.key===key),getAsync:async(id:number)=>files.find(file=>file.id===id)},
  Fulltext:{getPages:async()=>({total:9})},
  getMainWindow:()=>({IOUtils:{stat:async(path:string)=>({size:sizes[path]??0}),read:async(path:string)=>new TextEncoder().encode(heads[path]??'')}}),
 }as unknown as RuntimeZotero;
 const info=await inspectLocalItem(zotero,{libraryId:1,itemKey:'PARENT'},{pdfHealth:true});
 assert.equal(info.hasFulltext,true);
 assert.equal(info.fulltextPages,9);
 assert.equal(info.damagedPdfCount,2,'HTML 头和 0 字节都算损坏，正常的 PDF 不算');
 assert.deepEqual(info.damagedPdfNames,['补充材料','空白附件']);
 const quiet=await inspectLocalItem(zotero,{libraryId:1,itemKey:'PARENT'});
 assert.equal(quiet.damagedPdfCount,0,'未开启 pdfHealth 时不碰磁盘');
});
