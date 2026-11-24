import type {RuntimeZotero,RuntimeCreator} from '../runtime.js';
import type {JobContext} from '../../contracts/jobs.js';
import {TaskCancelledError,throwIfAborted} from '../../core/cancellation.js';
interface Translation{setIdentifier(value:{DOI:string}):void;setSearch(value:Record<string,string>):void;getTranslators():Promise<unknown[]>;setTranslator(value:unknown[]):void;translate(options:{libraryID:false;saveAttachments:false}):Promise<Array<Record<string,unknown>>>}
export interface PdfBibliography{fields:Record<string,string>;creators:RuntimeCreator[]}
const normalizeDoi=(value:string)=>value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').toLowerCase();
function similarTitle(a:string,b:string){
 const words=(v:string)=>new Set(v.normalize('NFKD').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]),left=words(a),right=words(b);
 return left.size>=3&&[...left].filter(w=>right.has(w)).length/Math.max(left.size,right.size)>=0.85;
}
/** Zotero's DOI/search translators return bibliographic JSON without saving items or attachments. */
export async function readPdfBibliography(zotero:RuntimeZotero,title:string,doi:string|null,ctx?:JobContext):Promise<PdfBibliography>{
 const fallback:PdfBibliography={fields:{title,...(doi?{DOI:doi}:{})},creators:[]};
 throwIfAborted(ctx?.signal);
 const Search=(zotero as RuntimeZotero&{Translate?:{Search:new()=>Translation}}).Translate?.Search;
 if(!Search)return fallback;
 const timers=zotero.getMainWindow?.() as unknown as {setTimeout?:typeof setTimeout;clearTimeout?:typeof clearTimeout}|null;
 const schedule=(callback:()=>void,ms:number)=>timers?.setTimeout?timers.setTimeout(callback,ms):setTimeout(callback,ms);
 const cancelTimer=(timer:ReturnType<typeof setTimeout>)=>timers?.clearTimeout?timers.clearTimeout(timer):clearTimeout(timer);
 let timer:ReturnType<typeof setTimeout>|undefined,onAbort:(()=>void)|undefined;
 try{
  const lookup=async()=>{
   const translation=new Search();if(doi)translation.setIdentifier({DOI:doi});else translation.setSearch({itemType:'journalArticle',title});
   const translators=await translation.getTranslators();throwIfAborted(ctx?.signal);if(!translators.length)return fallback;
   translation.setTranslator(translators);
   const records=await translation.translate({libraryID:false,saveAttachments:false});throwIfAborted(ctx?.signal);
   const record=records.find(record=>doi?typeof record.DOI==='string'&&normalizeDoi(record.DOI)===normalizeDoi(doi):typeof record.title==='string'&&similarTitle(title,record.title));
   if(!record)return fallback;
   const fields:Record<string,string>={};
   // 会议论文/书章在 Zotero 里不用 publicationTitle：翻译器会给出 proceedingsTitle/bookTitle 等，
   // 只取 publicationTitle 会让这类条目永远补不上"期刊"（实为会议名/书名）。
   for(const name of ['title','DOI','publicationTitle','proceedingsTitle','bookTitle','conferenceName','publisher','place','ISBN','date','volume','issue','pages','ISSN','abstractNote','url','language','shortTitle','journalAbbreviation','libraryCatalog','rights'])if(typeof record[name]==='string'&&record[name].trim())fields[name]=record[name];
   const creators:RuntimeCreator[]=Array.isArray(record.creators)?record.creators.filter((value):value is RuntimeCreator=>!!value&&typeof value==='object'&&('lastName'in value||'name'in value)).map(value=>({firstName:typeof value.firstName==='string'?value.firstName:'',lastName:typeof value.lastName==='string'?value.lastName:'',...(typeof value.name==='string'?{name:value.name}:{}),creatorType:'author'})):[];
   return {fields:{...fallback.fields,...fields},creators};
  };
  return await Promise.race([lookup(),new Promise<PdfBibliography>((resolve,reject)=>{timer=schedule(()=>resolve(fallback),20000);onAbort=()=>reject(new TaskCancelledError());ctx?.signal.addEventListener('abort',onAbort,{once:true});if(ctx?.signal.aborted)onAbort();})]);
 }catch(error){throwIfAborted(ctx?.signal);zotero.debug?.('[paper-enricher] PDF 文献元数据检索未完成，保留已解析题名与 DOI');return fallback;}
 finally{if(timer)cancelTimer(timer);if(onAbort)ctx?.signal.removeEventListener('abort',onAbort);}
}
