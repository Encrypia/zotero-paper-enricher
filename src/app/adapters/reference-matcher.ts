import type {HttpClient} from '../../contracts/http.js';
import type {WorkIdentity} from '../../contracts/identity.js';
import type {JobContext} from '../../contracts/jobs.js';
import type {PdfReference} from '../reference-layout.js';
import {normalizeReferenceText} from '../reference-layout.js';
import {sleepWithSignal,TaskCancelledError} from '../../core/cancellation.js';
import {compactReferenceMatches,parseCompactReference,type CompactCandidate} from './compact-reference.js';
export interface ReferenceCandidate extends CompactCandidate {doi:string;title:string;year:number|null}
export interface ReferenceMatch {doiList:Array<string|null>;verified:number;conflicts:number;unmatchedApiDois:string[];candidateCount:number}
export const normalizedDoi=(s:unknown):string|null=>typeof s==='string'&&/^10\.\d{4,9}\/\S+$/i.test(s.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,''))?s.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').toLowerCase():null;
function titleMatches(text:string,candidate:ReferenceCandidate):boolean{
 const title=normalizeReferenceText(candidate.title);if(title.length<20)return false;
 const years:string[]=text.match(/\b[12]\d{3}\b/g)??[];
 return normalizeReferenceText(text).includes(title)&&(!candidate.year||!years.length||years.includes(String(candidate.year)));
}
const referenceMatches=(text:string,candidate:ReferenceCandidate)=>titleMatches(text,candidate)||compactReferenceMatches(text,candidate);
export function reconcileReferenceDois(refs:PdfReference[],candidates:ReferenceCandidate[],known:string[]):ReferenceMatch{
 const byDoi=new Map(candidates.map(c=>[c.doi,c])),api=new Set([...known,...byDoi.keys()]);let conflicts=0;
 const doiList:Array<string|null>=Array.from({length:Math.max(0,...refs.map(r=>r.number))},()=>null);
 for(const ref of refs){const hits=[...new Set(candidates.filter(c=>referenceMatches(ref.text,c)).map(c=>c.doi))],printed=[...new Set(ref.dois.map(normalizedDoi).filter((d):d is string=>!!d))];let doi:string|null=null;
  if(printed.length===1&&api.has(printed[0]!)){if(hits.length&&(!hits.includes(printed[0]!)||hits.length>1))conflicts++;else doi=printed[0]!;}
  else if(!printed.length&&hits.length===1)doi=hits[0]!;
  else if(printed.length||hits.length>1)conflicts++;
  doiList[ref.number-1]=doi;
 }
 const positioned=new Set(doiList.filter((d):d is string=>!!d));
 return {doiList,verified:positioned.size,conflicts,unmatchedApiDois:[...new Set(known)].filter(d=>!positioned.has(d)),candidateCount:byDoi.size};
}
export function createReferenceDoiMatcher(options:{http:HttpClient;credential?:(provider:string)=>Promise<string|null>;delayMs?:number}){
 const taskBlocks=new WeakMap<AbortSignal,Set<string>>();
 return async(identity:WorkIdentity,refs:PdfReference[],known:string[],ctx:JobContext):Promise<ReferenceMatch>=>{
  const candidates=new Map<string,ReferenceCandidate>(),blocked=taskBlocks.get(ctx.signal)??new Set<string>();taskBlocks.set(ctx.signal,blocked);let requests=0;
  const add=(doi:unknown,title:unknown,year:unknown,extra:Partial<CompactCandidate>={})=>{const key=normalizedDoi(doi);if(!key)return;const old=candidates.get(key);candidates.set(key,{...old,doi:key,title:old?.title||(typeof title==='string'?title:''),year:old?.year??(typeof year==='number'?year:null),authors:old?.authors?.length?old.authors:extra.authors,journals:[...new Set([...(old?.journals??[]),...(extra.journals??[])])],volume:old?.volume??extra.volume,firstPage:old?.firstPage??extra.firstPage,articleNumber:old?.articleNumber??extra.articleNumber})};
  const surname=(name:string)=>(name.match(/[\p{L}\p{M}]+/gu)??[]).filter(word=>word.length>1).join(' ');
  const stringValue=(value:unknown)=>typeof value==='string'||typeof value==='number'?String(value):null;
  const crossrefExtra=(r:any):Partial<CompactCandidate>=>({authors:Array.isArray(r.author)?r.author.map((a:any)=>a?.family).filter((v:unknown)=>typeof v==='string'&&v):typeof r.author==='string'?[surname(r.author)]:[],journals:[...(Array.isArray(r['container-title'])?r['container-title']:[]),...(Array.isArray(r['short-container-title'])?r['short-container-title']:[]),...(r['journal-title']?[r['journal-title']]:[])].filter(v=>typeof v==='string'&&v),volume:stringValue(r.volume),firstPage:stringValue(r.page??r['first-page']),articleNumber:stringValue(r['article-number'])});
  const openalexAdd=(r:any)=>add(r.doi,r.title,r.publication_year,{authors:r.authorships?.map((a:any)=>a.author?.display_name?.trim().split(/\s+/).at(-1)).filter(Boolean)??[],journals:r.primary_location?.source?.display_name?[r.primary_location.source.display_name]:[],volume:r.biblio?.volume??null,firstPage:r.biblio?.first_page??null});
  const get=async(provider:string,url:string):Promise<any>=>{
   if(ctx.signal.aborted)throw new TaskCancelledError();if(blocked.has(provider))return null;
   if(requests++)await sleepWithSignal(options.delayMs??200,ctx.signal);
   const key=await options.credential?.(provider);const headers:Record<string,string>={Accept:'application/json'};
   if(key)headers[provider==='crossref'?'Crossref-Plus-API-Token':'Authorization']=`Bearer ${key}`;
   const r=await options.http.request(url,{signal:ctx.signal,headers,timeoutMs:15000,maxBytes:8*1024*1024});
   if([401,403,429].includes(r.status)){blocked.add(provider);return null}if(r.status<200||r.status>=300)return null;
   try{return JSON.parse(r.body)}catch{return null}
  };
  const safeGet=async(provider:string,url:string)=>{try{return await get(provider,url)}catch(e){if(ctx.signal.aborted)throw e;return null}};
  if(identity.doi){
   ctx.reportProgress({currentLabel:'参考文献排序 · 获取 API 对照信息'});
   const root=await safeGet('crossref',`https://api.crossref.org/works/${encodeURIComponent(identity.doi)}`);
   if(normalizedDoi(root?.message?.DOI)===normalizedDoi(identity.doi))for(const r of root.message.reference??[])add(r.DOI,r['article-title'],Number(r.year)||null,crossrefExtra(r));
   const work=await safeGet('openalex',`https://api.openalex.org/works/https://doi.org/${encodeURIComponent(identity.doi)}?select=id,doi,referenced_works`);
   if(normalizedDoi(work?.doi)===normalizedDoi(identity.doi)){
    const ids=(work.referenced_works??[]).map((id:string)=>id.replace(/^https:\/\/openalex.org\//,'')).filter((id:string)=>/^W\d+$/.test(id));
    for(let n=0;n<ids.length&&!blocked.has('openalex');n+=50){const batch=await safeGet('openalex',`https://api.openalex.org/works?filter=openalex_id:${ids.slice(n,n+50).join('|')}&per-page=50&select=doi,title,publication_year,biblio,primary_location,authorships`);for(const r of batch?.results??[])openalexAdd(r);}
   }
  }
  // Fill metadata only in this task; persistent citation cache remains DOI-only.
  const hasCompact=refs.some(ref=>!ref.dois.length&&parseCompactReference(ref.text));
  const needsMetadata=(doi:string)=>{const c=candidates.get(doi);return !c?.title||hasCompact&&(!c.authors?.length||!c.journals?.length||!c.volume||!c.firstPage&&!c.articleNumber)};
  const missing=[...new Set([...known,...candidates.keys()])].filter(needsMetadata);
  for(let n=0;n<missing.length&&!blocked.has('openalex');n+=40){const batch=await safeGet('openalex',`https://api.openalex.org/works?filter=doi:${missing.slice(n,n+40).map(encodeURIComponent).join('|')}&per-page=50&select=doi,title,publication_year,biblio,primary_location,authorships`);for(const r of batch?.results??[])openalexAdd(r);}
  for(const [index,doi]of missing.entries())if(needsMetadata(doi)&&!blocked.has('crossref')){ctx.reportProgress({currentLabel:`参考文献排序 · 核对 DOI ${index+1}/${missing.length}`});const r=(await safeGet('crossref',`https://api.crossref.org/works/${encodeURIComponent(doi)}`))?.message;if(normalizedDoi(r?.DOI)===doi)add(r.DOI,r.title?.[0],r.issued?.['date-parts']?.[0]?.[0],crossrefExtra(r));}
  let matched=reconcileReferenceDois(refs,[...candidates.values()],known);
  for(const ref of refs){if(matched.doiList[ref.number-1]||blocked.has('crossref'))continue;
   ctx.reportProgress({currentLabel:`参考文献排序 · 文献匹配 ${ref.number}/${refs.length}`});
   const search=await safeGet('crossref',`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(ref.text.slice(0,600))}&rows=3`);
   for(const r of search?.message?.items??[]) {const candidate={doi:normalizedDoi(r.DOI),title:r.title?.[0]??'',year:r.issued?.['date-parts']?.[0]?.[0]??null,...crossrefExtra(r)};if(candidate.doi&&referenceMatches(ref.text,{...candidate,doi:candidate.doi}))add(candidate.doi,candidate.title,candidate.year,candidate);}
   matched=reconcileReferenceDois(refs,[...candidates.values()],known);
  }
  return matched;
 };
}
