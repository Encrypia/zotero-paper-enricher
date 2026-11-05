import {createWorkIdentity, type WorkIdentity} from '../../contracts/identity.js';
import {createProvenance} from '../../contracts/provenance.js';
import type {StoredCitationGraph, StoredCitationSummary} from '../../contracts/storage.js';
import {citationGraphPending} from '../../contracts/citations.js';

/** 唯一的落盘形式：DOI列表及续抓状态，绝不缓存邻居的书目信息。 */
export interface DoiCitationCache {
  format:'doi-list-v1';
  identity: Pick<WorkIdentity,'doi'|'pmid'|'arxivId'|'openAlexId'|'semanticScholarId'|'item'> & {title?:string|null};
  direction:StoredCitationGraph['direction'];
  doiList:Array<string|null>;
  unpositionedDois?:string[];
  referenceOrderConfirmed?:boolean;
  counts:StoredCitationGraph['counts'];
  coverage:StoredCitationGraph['coverage'];
  schemaVersion:string;
}
export function normalizeCachedDoi(value:unknown):string|null {
  if(typeof value!=='string')return null;
  const doi=value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').replace(/^doi:\s*/i,'').toLowerCase();
  return /^10\.\d{4,9}\/\S+$/.test(doi)?doi:null;
}
export function isDoiCitationCache(value:unknown):value is DoiCitationCache {
  return !!value&&typeof value==='object'&&(value as DoiCitationCache).format==='doi-list-v1';
}
export function encodeCitationCache(graph:StoredCitationGraph|DoiCitationCache):DoiCitationCache {
  if(isDoiCitationCache(graph))return graph;
  const {doi,pmid,arxivId,openAlexId,semanticScholarId,item}=graph.identity;
  const identity={doi,pmid,arxivId,openAlexId,semanticScholarId,item,...(!doi&&!pmid&&!arxivId&&!openAlexId&&!semanticScholarId&&!item?{title:graph.identity.title}: {})};
  const result:DoiCitationCache={format:'doi-list-v1',identity,direction:graph.direction,doiList:[],counts:graph.counts,coverage:graph.coverage,schemaVersion:graph.schemaVersion};
  if(graph.direction==='citations'){
    result.doiList=[...new Set(graph.edges.flatMap(edge=>{const value=normalizeCachedDoi(edge.citingWork.doi);return value?[value]:[]}))];
    return result;
  }
  result.doiList=(graph.referenceDoiList??[]).map(normalizeCachedDoi);
  const unknown=new Set((graph.unpositionedDois??[]).map(normalizeCachedDoi).filter((value):value is string=>!!value));
  const reported=graph.counts.find(value=>value.count!==null&&value.count>=0)?.count ?? 0;
  let numbered=graph.referenceOrderConfirmed===true;
  let conflicting=false;
  for(const edge of graph.edges){
    const value=normalizeCachedDoi(edge.citedWork.doi),number=edge.referenceNumber;
    if(Number.isInteger(number)&&number!>0&&number!<=1000000){
      numbered=true;
      while(result.doiList.length<number!)result.doiList.push(null);
      // 同一编号存在冲突时留空，绝不以另一条DOI顶替。
      const old=result.doiList[number!-1];
      if(old&&value&&old!==value){result.doiList[number!-1]=null;unknown.add(old);unknown.add(value);conflicting=true;}
      else if(value)result.doiList[number!-1]=value;
    }else if(value)unknown.add(value);
  }
  if(reported<=1000000)while(result.doiList.length<reported)result.doiList.push(null);
  for(const value of result.doiList)if(value)unknown.delete(value);
  result.unpositionedDois=[...unknown];
  const manuallyUnconfirmed=graph.referenceOrderConfirmed===false&&graph.counts[0]?.provider==='manual-reference-order';
  result.referenceOrderConfirmed=manuallyUnconfirmed?false:reported===0&&result.doiList.length===0&&unknown.size===0 ? true : !conflicting&&numbered&&(graph.referenceOrderConfirmed===true||unknown.size===0)&&(result.doiList.some(Boolean)||unknown.size===0);
  return result;
}
export function citationCacheSummary(cache:DoiCitationCache):StoredCitationSummary {
  const count=cache.counts.find(value=>value.count!==null&&Number.isInteger(value.count)&&value.count>=0)?.count??null;
  const edgeCount=cache.direction==='references'?new Set([...cache.doiList.filter((value):value is string=>!!value),...(cache.unpositionedDois??[])]).size:cache.doiList.length;
  const metadata={identity:createWorkIdentity(cache.identity),direction:cache.direction,counts:cache.counts,coverage:cache.coverage,schemaVersion:cache.schemaVersion};
  // 这里仅需要长度，不构造任何邻居文献对象。
  const pending=citationGraphPending({...metadata,edges:{length:edgeCount} as readonly unknown[]});
  return {...metadata,count,edgeCount,pending,...(cache.direction==='references'?{referenceOrderConfirmed:cache.referenceOrderConfirmed===true&&(cache.doiList.some(Boolean)||!cache.unpositionedDois?.length)}: {})};
}
/** 兼容仍消费图的旧模块；只临时构建最小身份，不恢复或获取文献详情。 */
export function decodeCitationCache(cache:DoiCitationCache):StoredCitationGraph {
  const summary=citationCacheSummary(cache);
  const provenance=createProvenance({provider:'doi-cache',fetchedAt:cache.counts[0]?.fetchedAt??new Date(0).toISOString(),method:'doi-list-cache'});
  const seed=summary.identity;
  const edge=(doi:string,number?:number)=>({citingWork:cache.direction==='references'?seed:createWorkIdentity({doi}),citedWork:cache.direction==='references'?createWorkIdentity({doi}):seed,provenance,unresolved:false,unresolvedLabel:null,...(number?{referenceNumber:number}: {})});
  const edges=cache.doiList.flatMap((doi,index)=>doi?[edge(doi,cache.direction==='references'?index+1:undefined)]:[]);
  if(cache.direction==='references')edges.push(...(cache.unpositionedDois??[]).map(doi=>edge(doi)));
  return {identity:seed,direction:cache.direction,counts:cache.counts,coverage:cache.coverage,schemaVersion:cache.schemaVersion,edges,...(cache.direction==='references'?{referenceDoiList:cache.doiList,unpositionedDois:cache.unpositionedDois,referenceOrderConfirmed:summary.referenceOrderConfirmed}: {})};
}
