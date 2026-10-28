import type {ItemRef} from '../../contracts/identity.js';
import type {AttachmentRef} from '../../contracts/fulltext.js';
import {readJsonPref,writeJsonPref,type PrefAccess} from './prefs.js';

/** Small local identity warnings only; no PDF text or reference metadata. */
export interface PdfIdentityIssue {
 attachment:AttachmentRef;
 itemTitle:string;
 itemDoi:string|null;
 pdfTitle:string;
 pdfDoi:string|null;
 checkedAt:string;
}
export interface PdfIssueStore {
 readVerified?(item:ItemRef):PdfVerifiedRecord|null;
 writeVerified?(item:ItemRef,record:PdfVerifiedRecord|null):void;
 read(item:ItemRef):PdfIdentityIssue|null;
 write(item:ItemRef,issue:PdfIdentityIssue|null):void;
}
export interface PdfVerifiedRecord {attachment:AttachmentRef;itemTitle:string;itemDoi:string|null;modifiedTime:number;checkedAt:string}
export function createPdfIssueStore(prefs:PrefAccess):PdfIssueStore {
 const key=(item:ItemRef)=>`state.pdfIdentity.${item.libraryId}.${item.itemKey}`;
 return {
  readVerified(item){return readJsonPref<PdfVerifiedRecord|null>(prefs,key(item)+'.verified',null)},
  writeVerified(item,record){writeJsonPref(prefs,key(item)+'.verified',record)},
  read(item){
   const issue=readJsonPref<PdfIdentityIssue|null>(prefs,key(item),null);
   return issue&&typeof issue.itemTitle==='string'&&typeof issue.pdfTitle==='string'
    &&issue.attachment?.libraryId===item.libraryId&&typeof issue.attachment.itemKey==='string'?issue:null;
  },
  write(item,issue){writeJsonPref(prefs,key(item),issue)},
 };
}
