import type {RuntimeItem,RuntimeZotero} from '../runtime.js';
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
 * 本地可用的 PDF：只认文件真实存在。附件记录存在但文件没同步下来不算“可读全文”，
 * 但也不该再去出版社下载（见 hasPdfAttachmentRecord）。
 */
export async function primaryLocalPdf(zotero:RuntimeZotero,parent:RuntimeItem):Promise<RuntimeItem|null>{
 return articlePdf(zotero,parent);
}

/**
 * 「正文 PDF」：优先已核实的附件（`preferred`），否则取最佳附件/顺序里的第一份可读 PDF。
 *
 * 多条 PDF 的条目里，最佳附件不一定就是正文（可能是 SI、审稿回复或另一篇文献）；
 * 核对流程找到匹配的那一份后会把它的附件键记下来，后续页数、AI 全文、排序都用同一份。
 */
export async function articlePdf(
 zotero:RuntimeZotero,
 parent:RuntimeItem,
 preferred?:{libraryId:number;itemKey:string}|null,
):Promise<RuntimeItem|null>{
 const attachments=await orderedArticleAttachments(zotero,parent);
 if(preferred){
  const hit=attachments.find(item=>item.libraryID===preferred.libraryId&&item.key===preferred.itemKey);
  if(hit&&hit.attachmentContentType==='application/pdf'){
   try{if(await hit.fileExists())return hit}catch{/* 读不到就退回第一份 */}
  }
 }
 for(const item of attachments){
  if(item.attachmentContentType!=='application/pdf')continue;
  try{if(await item.fileExists())return item}catch{/* 读不到就当作缺失 */}
 }
 return null;
}
/**
 * 是否已经有 PDF 附件记录（无论本地文件在不在）。
 *
 * 用户要求：记录存在就当作“已有 PDF”，不取回、不重复下载——同步/下载交给 Zotero 自己。
 */
export async function hasPdfAttachmentRecord(zotero:RuntimeZotero,parent:RuntimeItem):Promise<boolean>{
 for(const item of await orderedArticleAttachments(zotero,parent)){
  if(item.attachmentContentType==='application/pdf')return true;
 }
 return false;
}
