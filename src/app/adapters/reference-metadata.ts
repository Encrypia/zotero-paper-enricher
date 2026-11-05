import type {RuntimeZotero} from '../runtime.js';
import type {JobContext} from '../../contracts/jobs.js';
import {throwIfAborted} from '../../core/cancellation.js';
import {referenceDoi} from '../../ui/reference-order.js';
import {readPdfBibliography} from './pdf-bibliography.js';
import {readJsonPref,writeJsonPref,type PrefAccess} from './prefs.js';

export interface ReferenceMetadata {title:string|null;year:number|null;journal:string|null}
export type ReferenceMetadataField=keyof ReferenceMetadata;
const empty=():ReferenceMetadata=>({title:null,year:null,journal:null});
const text=(value:unknown)=>typeof value==='string'&&value.trim()?value.trim():null;
function fields(value:Record<string,unknown>):ReferenceMetadata{
 const date=text(value.date),year=date?.match(/\b[12]\d{3}\b/);
 return {title:text(value.title),year:year?Number(year[0]):null,journal:text(value.publicationTitle)};
}
const merge=(a:ReferenceMetadata,b:ReferenceMetadata):ReferenceMetadata=>({title:a.title??b.title,year:a.year??b.year,journal:a.journal??b.journal});
const complete=(value:ReferenceMetadata)=>!!value.title&&value.year!==null&&!!value.journal;
/** Display-only, bounded session cache. Citation storage remains DOI lists, without bibliographic payloads. */
export function createReferenceMetadataReader(zotero:RuntimeZotero,prefs?:PrefAccess){
 const cache=new Map<string,ReferenceMetadata>(prefs?readJsonPref<Array<[string,ReferenceMetadata]>>(prefs,'citations.displayMetadata',[]).slice(-2000):[]);let dirty=false;
 const read=async(doi:string,libraryId:number,ctx:JobContext,seed:ReferenceMetadata=empty(),options:{remote?:boolean;fields?:ReferenceMetadataField[]}={}):Promise<ReferenceMetadata>=>{
  const normalized=referenceDoi(doi);if(!normalized)throw Error('无效 DOI');throwIfAborted(ctx.signal);
  const key=libraryId+'/'+normalized,cached=cache.get(key);let value=merge(seed,cached??empty());
  if(complete(value))return value;
  if(zotero.Search&&zotero.Items){
   const search=new zotero.Search();search.libraryID=libraryId;search.addCondition('DOI','is',normalized);
   for(const id of await search.search()){
    throwIfAborted(ctx.signal);const item=await zotero.Items.getAsync(id);
    if(Array.isArray(item)||!item||item.deleted||!item.isRegularItem()||referenceDoi(item.getField('DOI'))!==normalized)continue;
    value=merge(fields({title:item.getField('title'),date:item.getField('date'),publicationTitle:item.getField('publicationTitle')}),value);if(complete(value))break;
   }
  }
  const wanted=options.fields??['title','year','journal'];
  if(options.remote&&wanted.some(field=>value[field]===null)){
   const external=await readPdfBibliography(zotero,'',normalized,ctx);throwIfAborted(ctx.signal);
   if(referenceDoi(external.fields.DOI)===normalized){
    const found=fields(external.fields);value=merge(value,{title:wanted.includes('title')?found.title:null,year:wanted.includes('year')?found.year:null,journal:wanted.includes('journal')?found.journal:null});dirty=true;
   }
  }
  throwIfAborted(ctx.signal);
  if(value.title||value.year!==null||value.journal){cache.delete(key);cache.set(key,value);if(cache.size>2000)cache.delete(cache.keys().next().value!);}
  return value;
 };
 return Object.assign(read,{flush(){if(dirty&&prefs){writeJsonPref(prefs,'citations.displayMetadata',[...cache]);dirty=false;}}});
}
