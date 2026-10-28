import test from 'node:test';import assert from 'node:assert/strict';
import {setup,seedItem} from './helpers.js';
test('PDF拆分只在用户确认、原题名未变时执行，原条目保留且留下操作记录',async()=>{
 const f=setup({items:[seedItem()]});const item={libraryId:1,itemKey:'ITEM0001'},expectedTitle=f.zotero.readRecord(item)!.fields.title!;let calls=0;
 f.zotero.splitPdfAttachment=async(parent,attachment,title,doi)=>{calls++;assert.deepEqual(parent,item);assert.equal(attachment.itemKey,'PDFKEY');return f.zotero.createItem({libraryId:1,itemType:'journalArticle',fields:{title,DOI:doi}})};
 const request={item,attachment:{libraryId:1,itemKey:'PDFKEY'},pdfTitle:'Different real PDF article title',pdfDoi:null,expectedTitle,userConfirmed:false};
 assert.equal((await f.storage.splitMismatchedPdf!(request,f.ctx)).value,null);assert.equal(calls,0);
 assert.equal((await f.storage.splitMismatchedPdf!({...request,userConfirmed:true,expectedTitle:'changed'},f.ctx)).value,null);assert.equal(calls,0);
 const result=await f.storage.splitMismatchedPdf!({...request,userConfirmed:true},f.ctx);assert.ok(result.value);assert.equal(calls,1);assert.equal(f.zotero.readRecord(item)!.fields.title,expectedTitle);assert.equal(f.zotero.readRecord(result.value!)!.fields.title,request.pdfTitle);
 assert.ok((await f.storage.history(item,f.ctx)).value?.some(entry=>entry.action==='split_pdf_attachment'));
});
