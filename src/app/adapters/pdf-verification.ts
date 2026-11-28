import {orderedArticleAttachments} from './primary-pdf.js';
import type {ItemRef,WorkIdentity} from '../../contracts/identity.js';
import type {AttachmentRef} from '../../contracts/fulltext.js';
import type {JobContext} from '../../contracts/jobs.js';
import type {RuntimeZotero,RuntimeItem} from '../runtime.js';
import type {PdfIssueStore} from './pdf-issues.js';
/** Typesetting filenames are metadata, never a usable article title for splitting. */
export function usablePdfTitle(title:string):boolean{return title.trim().length>=5&&!/\.(?:indd|docx?|pptx?|pdf)\s*$/i.test(title)&&!/^\s*(?:untitled|microsoft\s+(?:word|powerpoint)|layout\s*\d*|document\s*\d*)\s*(?:[-:：]|$)/i.test(title)}
export async function pdfModifiedTime(zotero:RuntimeZotero,attachment:AttachmentRef):Promise<number|null>{
 try{
 const item=await zotero.Items?.getByLibraryAndKeyAsync(attachment.libraryId,attachment.itemKey) as (RuntimeItem&{attachmentModificationTime?:Promise<number|undefined>})|false|undefined;
 if(!item||!await item.fileExists())return null;
 const time=await item.attachmentModificationTime;return typeof time==='number'&&Number.isFinite(time)?time:null;
 }catch{return null;}
}
export function createPdfVerificationRecorder(zotero:RuntimeZotero,issues:PdfIssueStore){
 return async(attachment:AttachmentRef,identity:WorkIdentity,ctx:JobContext)=>{
  if(!identity.item||ctx.signal.aborted)return;
  const modifiedTime=await pdfModifiedTime(zotero,attachment);if(modifiedTime===null||ctx.signal.aborted)return;
  issues.writeVerified?.(identity.item,{attachment,itemTitle:identity.title??'',itemDoi:identity.doi,modifiedTime,checkedAt:ctx.now()});
  issues.write(identity.item,null);
 };
}
/**
 * 已核实的正文 PDF 附件；记录失效（附件换人、文件丢失、题名/DOI 或修改时间变化）时返回 null。
 *
 * 核实时可能匹配的不是“第一份 PDF”，所以这里必须按记录里的附件键校验，
 * 不能假设它就是 primaryLocalPdf。
 */
export async function readPdfVerified(zotero:RuntimeZotero,issues:PdfIssueStore,item:ItemRef):Promise<boolean>{
 const record=issues.readVerified?.(item);if(!record)return false;
 const parent=await zotero.Items?.getByLibraryAndKeyAsync(item.libraryId,item.itemKey);if(!parent)return false;
 const attachment=(await orderedArticleAttachments(zotero,parent)).find(
  entry=>entry.libraryID===record.attachment.libraryId&&entry.key===record.attachment.itemKey);
 const exists=attachment&&attachment.attachmentContentType==='application/pdf'
  ? await attachment.fileExists().catch(()=>false)
  : false;
 const doi=String(parent.getField('DOI')||'').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').toLowerCase();
 const valid=Boolean(exists)&&String(parent.getField('title'))===record.itemTitle&&doi===(record.itemDoi??'').toLowerCase()&&await pdfModifiedTime(zotero,record.attachment)===record.modifiedTime;
 if(!valid)issues.writeVerified?.(item,null);return valid;
}

/** 当前条目已核实的正文 PDF；没有核实记录或记录失效时为 null。 */
export async function readPreferredPdf(zotero:RuntimeZotero,issues:PdfIssueStore,item:ItemRef):Promise<AttachmentRef|null>{
 const record=issues.readVerified?.(item);if(!record)return null;
 return await readPdfVerified(zotero,issues,item)?record.attachment:null;
}

export function createPdfVerificationLookup(zotero:RuntimeZotero,issues:PdfIssueStore){
 return async(attachment:AttachmentRef,identity:WorkIdentity):Promise<boolean>=>{
  if(!identity.item||!await readPdfVerified(zotero,issues,identity.item))return false;
  const record=issues.readVerified?.(identity.item);
  return !!record&&record.attachment.libraryId===attachment.libraryId&&record.attachment.itemKey===attachment.itemKey&&record.itemTitle===(identity.title??'')&&(record.itemDoi??'').toLowerCase()===(identity.doi??'').toLowerCase();
 };
}
