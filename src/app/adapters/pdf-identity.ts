import type {RuntimeZotero,RuntimeItem} from '../runtime.js';
import type {StorageService} from '../../contracts/storage.js';
import type {WorkIdentity,ItemRef} from '../../contracts/identity.js';
import type {AttachmentRef} from '../../contracts/fulltext.js';
import type {JobContext} from '../../contracts/jobs.js';
import type {FulltextGateway} from '../../modules/fulltext/index.js';
import type {ReferenceLayout} from '../reference-layout.js';
import {TaskCancelledError} from '../../core/cancellation.js';
import type {PdfIssueStore} from './pdf-issues.js';
import {usablePdfTitle} from './pdf-verification.js';
export function createPdfMismatchHandler(zotero:RuntimeZotero,storage:StorageService,issues?:PdfIssueStore){
 return async(attachment:AttachmentRef,identity:WorkIdentity,title:string,doi:string|null,ctx:JobContext)=>{
  if(ctx.signal.aborted)throw new TaskCancelledError();
  if(!usablePdfTitle(title))return 'PDF 元数据未提供可用题名，尚未核实对应关系';
  if(issues&&identity.item){issues.writeVerified?.(identity.item,null);issues.write(identity.item,{attachment,itemTitle:identity.title??'',itemDoi:identity.doi,pdfTitle:title,pdfDoi:doi,checkedAt:ctx.now()});return 'PDF 标题与条目不符；点击全文列 * 查看并拆分';}
  if((ctx as JobContext&{paperEnricherPdfMismatchTest?:string}).paperEnricherPdfMismatchTest==='cancel')return `PDF 标题与条目不符，测试未确认拆分；PDF 题名：${title}`;
  const win=zotero.getMainWindow?.() as unknown as {confirm(message:string):boolean};
  const approved=win?.confirm(`PDF 标题与文献条目不一致。\n\n文献：${identity.title??''}\nPDF：${title}\n\n是否拆成两个条目？\n确认后将创建以 PDF 题名命名的新条目，并把这个 PDF 移到新条目下；原文献资料保留。`);
  if(ctx.signal.aborted)throw new TaskCancelledError();
  if(!approved)return 'PDF 标题不符，用户取消拆分，未执行后续提取';
  if(!identity.item||!storage.splitMismatchedPdf)return 'PDF 标题不符，拆分通道不可用，未执行后续提取';
  const result=await storage.splitMismatchedPdf({item:identity.item,attachment,pdfTitle:title,pdfDoi:doi,expectedTitle:identity.title??'',userConfirmed:true},ctx);
  return result.value?'已按用户确认拆分为两个条目，原条目不再使用该 PDF':result.note??result.error?.message??'PDF 拆分未完成，未执行后续提取';
 };
}
export type PdfHeaderReader=(attachment:AttachmentRef,ctx:JobContext,identity?:WorkIdentity,headerOnly?:boolean)=>Promise<ReferenceLayout>;
export function createPdfIdentityWorkflow(zotero:RuntimeZotero,storage:StorageService,base:FulltextGateway,read:PdfHeaderReader,issues?:PdfIssueStore){
 const readIssue=async(item:ItemRef)=>{
  const issue=issues?.read(item);if(!issue)return null;
  if(!usablePdfTitle(issue.pdfTitle)){issues?.write(item,null);return null;}
  const parent=await zotero.Items?.getByLibraryAndKeyAsync(item.libraryId,item.itemKey);
  const pdf=await zotero.Items?.getByLibraryAndKeyAsync(issue.attachment.libraryId,issue.attachment.itemKey) as (RuntimeItem&{parentID?:number})|false|undefined;
  const doi=String(parent&&parent.getField('DOI')||'').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').toLowerCase();
  if(!parent||!pdf||(pdf.parentID??pdf.parentItemID)!==parent.id||String(parent.getField('title'))!==issue.itemTitle||doi!==(issue.itemDoi??'').toLowerCase()||!await pdf.fileExists()){issues?.write(item,null);return null;}
  return issue;
 };
 const resolveIssue=async(item:ItemRef,ctx:JobContext)=>{
  const issue=await readIssue(item);if(!issue)return {ok:false,message:'异常已失效，请重新核对 PDF'};
  const identity=(await storage.resolveIdentity(item,ctx)).value;if(!identity)return {ok:false,message:'条目身份无法核实'};
  const message=await createPdfMismatchHandler(zotero,storage)(issue.attachment,identity,issue.pdfTitle,issue.pdfDoi,ctx);
  const remaining=await readIssue(item);return {ok:!remaining,message};
 };
 const verifyItem=async(item:ItemRef,ctx:JobContext)=>{
  const pdf=(await base.listLocalAttachments(item)).find(a=>a.fileExists&&a.contentType==='application/pdf');if(!pdf)return {ok:true,message:'',hasPdf:false};
  const identity=(await storage.resolveIdentity(item,ctx)).value;if(!identity)return {ok:false,message:'条目身份无法核实，未读取 PDF',hasPdf:true};
  const result=await read(pdf.attachment,ctx,identity,true);if(result.identityMatched===true)issues?.write(item,null);else issues?.writeVerified?.(item,null);return {ok:result.identityMatched===true,message:result.identityNote??'',hasPdf:true};
 };
 const guardExtract=async(attachment:AttachmentRef,maxPages:number|null,ctx:JobContext)=>{
  const pdf=await zotero.Items?.getByLibraryAndKeyAsync(attachment.libraryId,attachment.itemKey) as (RuntimeItem&{parentID?:number})|false|undefined;
  const parentId=pdf&&(pdf.parentID??pdf.parentItemID);if(!parentId)return null;const found=await zotero.Items?.getAsync(parentId);const parent=Array.isArray(found)?found[0]:found;if(!parent)return null;
  const id=(await storage.resolveIdentity({libraryId:parent.libraryID,itemKey:parent.key},ctx)).value;if(!id)return null;
   let check:ReferenceLayout;
   try{check=await read(attachment,ctx,id,true);}
   catch(error){
     if(ctx.signal.aborted)return null;
     // 页面读取通道不可用（没有 Reader 预览或 ChromeWorker，例如精简运行环境）时
     // 无法核对 PDF 与条目是否对应：退回“只抽取文本层”，与引入核对之前的行为一致，
     // 不因为核对本身跑不起来就让整篇全文失败。
     return base.extractPdfText(attachment,maxPages);
   }
   if(check.identityMatched!==true||ctx.signal.aborted)return null;
   return base.extractPdfText(attachment,maxPages);
  };
 return {verifyItem,guardExtract,readIssue,resolveIssue};
}
