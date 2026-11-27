import type {RuntimeItem,RuntimeZotero} from '../runtime.js';
import { restoreStoredFile } from './cloud-file-restore.js';
/** Supplement files remain in Zotero; they are not article fulltext candidates. */
export function isSupplementPdf(item:RuntimeItem):boolean{
 if(item.attachmentContentType!=='application/pdf')return false;
 const pdf=item as RuntimeItem&{attachmentFilename?:string};
 const title=String(item.getField?.('title')??''),filename=String(pdf.attachmentFilename??'');
 return /(?:supplement(?:al|ary)?|supporting[ _-]*(?:information|material|data)|additional[ _-]*(?:file|material)|peer[ _-]*review[ _-]*(?:file|of)|reviewer[ _-]*(?:report|comments)|author[ _-]*(?:reply|response)|审稿|补充(?:材料|信息|数据)|附录)/i.test(title+' '+filename)||/(?:^|[_. -])(?:suppl|esm|si(?:\d+)?|s\d+)(?:[_. -]|$)/i.test(filename);
}
/** Mirrors the attachment Zotero opens by default, instead of alphabetical attachment order. */
export async function orderedArticleAttachments(zotero:RuntimeZotero,parent:RuntimeItem):Promise<RuntimeItem[]>{
 const result:RuntimeItem[]=[],seen=new Set<number>();
 const append=(item:RuntimeItem|false|undefined)=>{if(item&&!item.deleted&&!seen.has(item.id)){seen.add(item.id);if(!isSupplementPdf(item))result.push(item)}};
 const native=parent as RuntimeItem&{getBestAttachment?():Promise<RuntimeItem|false>};
 if(native.getBestAttachment)try{append(await native.getBestAttachment())}catch{}
 for(const id of parent.getAttachments()){if(seen.has(id))continue;const raw=await zotero.Items?.getAsync(id);append(Array.isArray(raw)?raw[0]:raw)}
 return result;
}
/**
 * 附件记录里有 PDF 但本地没有文件（多见于云端已有、按需同步尚未取回）。
 * 命中时不应再去出版社下载，否则同一篇会多出第二个附件。
 */
export async function cloudOnlyPdf(zotero:RuntimeZotero,parent:RuntimeItem):Promise<boolean>{
 for(const item of await orderedArticleAttachments(zotero,parent)){
  if(item.attachmentContentType!=='application/pdf')continue;
  try{return !(await item.fileExists())}catch{return true}
 }
 return false;
}
/**
 * 本地可用的 PDF：文件存在就直接用；只有附件记录、文件缺失时先让 Zotero 从云端取回。
 * 取回成功同样算“已有 PDF”，不触发出版社下载。
 */
export async function primaryLocalPdf(zotero:RuntimeZotero,parent:RuntimeItem):Promise<RuntimeItem|null>{
 const missing:RuntimeItem[]=[];
 for(const item of await orderedArticleAttachments(zotero,parent)){
  if(item.attachmentContentType!=='application/pdf')continue;
  try{if(await item.fileExists())return item}catch{/* 视为缺失，尝试云端 */}
  if(missing.length<2)missing.push(item);
 }
 for(const item of missing){
  const result=await restoreStoredFile(zotero,item);
  if(result.restored)return item;
 }
 return null;
}
