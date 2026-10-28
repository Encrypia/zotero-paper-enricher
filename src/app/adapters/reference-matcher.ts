import type {HttpClient} from '../../contracts/http.js';
import type {WorkIdentity} from '../../contracts/identity.js';
import type {JobContext} from '../../contracts/jobs.js';
import type {PdfReference} from '../reference-layout.js';
import {normalizeReferenceText} from '../reference-layout.js';
import {sleepWithSignal,TaskCancelledError} from '../../core/cancellation.js';
export interface ReferenceCandidate {doi:string;title:string;year:number|null}
export interface ReferenceMatch {doiList:Array<string|null>;verified:number;conflicts:number;unmatchedApiDois:string[];candidateCount:number}
export const normalizedDoi=(s:unknown):string|null=>typeof s==='string'&&/^10\.\d{4,9}\/\S+$/i.test(s.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,''))?s.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').toLowerCase():null;
function titleMatches(text:string,candidate:ReferenceCandidate):boolean{
 const title=normalizeReferenceText(candidate.title);if(title.length<20)return false;
 const years:string[]=text.match(/\b(?:19|20)\d{2}\b/g)??[];
 return normalizeReferenceText(text).includes(title)&&(!candidate.year||!years.length||years.includes(String(candidate.year)));
}
export function reconcileReferenceDois(refs:PdfReference[],candidates:ReferenceCandidate[],known:string[]):ReferenceMatch{
 const byDoi=new Map(candidates.map(c=>[c.doi,c])),api=new Set([...known,...byDoi.keys()]);let conflicts=0;
 const doiList:Array<string|null>=Array.from({length:Math.max(0,...refs.map(r=>r.number))},()=>null);
 for(const ref of refs){const hits=[...new Set(candidates.filter(c=>titleMatches(ref.text,c)).map(c=>c.doi))],printed=[...new Set(ref.dois.map(normalizedDoi).filter((d):d is string=>!!d))];let doi:string|null=null;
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
  const add=(doi:unknown,title:unknown,year:unknown)=>{const key=normalizedDoi(doi);if(key)candidates.set(key,{doi:key,title:typeof title==='string'?title:'',year:typeof year==='number'?year:null})};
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
   if(normalizedDoi(root?.message?.DOI)===normalizedDoi(identity.doi))for(const r of root.message.reference??[])add(r.DOI,r['article-title'],Number(r.year)||null);
   const work=await safeGet('openalex',`https://api.openalex.org/works/https://doi.org/${encodeURIComponent(identity.doi)}?select=id,doi,referenced_works`);
   if(normalizedDoi(work?.doi)===normalizedDoi(identity.doi)){
    const ids=(work.referenced_works??[]).map((id:string)=>id.replace(/^https:\/\/openalex.org\//,'')).filter((id:string)=>/^W\d+$/.test(id));
    for(let n=0;n<ids.length&&!blocked.has('openalex');n+=50){const batch=await safeGet('openalex',`https://api.openalex.org/works?filter=openalex_id:${ids.slice(n,n+50).join('|')}&per-page=50&select=doi,title,publication_year`);for(const r of batch?.results??[])add(r.doi,r.title,r.publication_year);}
   }
  }
  // Fill metadata only in this task; persistent citation cache remains DOI-only.
  const missing=[...new Set([...known,...candidates.keys()])].filter(doi=>!candidates.get(doi)?.title);
  for(let n=0;n<missing.length&&!blocked.has('openalex');n+=40){const batch=await safeGet('openalex',`https://api.openalex.org/works?filter=doi:${missing.slice(n,n+40).map(encodeURIComponent).join('|')}&per-page=50&select=doi,title,publication_year`);for(const r of batch?.results??[])add(r.doi,r.title,r.publication_year);}
  for(const [index,doi]of missing.entries())if(!candidates.get(doi)?.title&&!blocked.has('crossref')){ctx.reportProgress({currentLabel:`参考文献排序 · 核对 DOI ${index+1}/${missing.length}`});const r=(await safeGet('crossref',`https://api.crossref.org/works/${encodeURIComponent(doi)}`))?.message;if(normalizedDoi(r?.DOI)===doi)add(r.DOI,r.title?.[0],r.issued?.['date-parts']?.[0]?.[0]);}
  let matched=reconcileReferenceDois(refs,[...candidates.values()],known);
  for(const ref of refs){if(matched.doiList[ref.number-1]||blocked.has('crossref'))continue;
   ctx.reportProgress({currentLabel:`参考文献排序 · 题名匹配 ${ref.number}/${refs.length}`});
   const search=await safeGet('crossref',`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(ref.text.slice(0,600))}&rows=3&select=DOI,title,issued`);
   for(const r of search?.message?.items??[]) {const candidate={doi:normalizedDoi(r.DOI),title:r.title?.[0]??'',year:r.issued?.['date-parts']?.[0]?.[0]??null};if(candidate.doi&&titleMatches(ref.text,{...candidate,doi:candidate.doi}))add(candidate.doi,candidate.title,candidate.year);}
   matched=reconcileReferenceDois(refs,[...candidates.values()],known);
  }
  return matched;
 };
}
