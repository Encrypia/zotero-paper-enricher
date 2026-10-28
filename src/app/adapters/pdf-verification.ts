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
export async function readPdfVerified(zotero:RuntimeZotero,issues:PdfIssueStore,item:ItemRef):Promise<boolean>{
 const record=issues.readVerified?.(item);if(!record)return false;
 const parent=await zotero.Items?.getByLibraryAndKeyAsync(item.libraryId,item.itemKey);if(!parent)return false;
 let primary:RuntimeItem|undefined;
 for(const id of parent.getAttachments()){const raw=await zotero.Items?.getAsync(id),pdf=Array.isArray(raw)?raw[0]:raw;if(pdf?.attachmentContentType==='application/pdf'&&await pdf.fileExists()){primary=pdf;break;}}
 const doi=String(parent.getField('DOI')||'').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').toLowerCase();
 const valid=primary?.key===record.attachment.itemKey&&primary.libraryID===record.attachment.libraryId&&String(parent.getField('title'))===record.itemTitle&&doi===(record.itemDoi??'').toLowerCase()&&await pdfModifiedTime(zotero,record.attachment)===record.modifiedTime;
 if(!valid)issues.writeVerified?.(item,null);return valid;
}

export function createPdfVerificationLookup(zotero:RuntimeZotero,issues:PdfIssueStore){
 return async(attachment:AttachmentRef,identity:WorkIdentity):Promise<boolean>=>{
  if(!identity.item||!await readPdfVerified(zotero,issues,identity.item))return false;
  const record=issues.readVerified?.(identity.item);
  return !!record&&record.attachment.libraryId===attachment.libraryId&&record.attachment.itemKey===attachment.itemKey&&record.itemTitle===(identity.title??'')&&(record.itemDoi??'').toLowerCase()===(identity.doi??'').toLowerCase();
 };
}
