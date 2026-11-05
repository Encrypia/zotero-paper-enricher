import type {ItemRef} from '../../contracts/identity.js';
import type {JobContext} from '../../contracts/jobs.js';
import type {StorageService} from '../../contracts/storage.js';
import type {WorkAffiliation,AffiliationRecord} from '../../contracts/affiliation.js';
import {createProvenance} from '../../contracts/provenance.js';
import {throwIfAborted} from '../../core/cancellation.js';
import type {RuntimeZotero} from '../runtime.js';
export type AffiliationListKind='country'|'institution';
export interface AffiliationListRow {originalKey?:string;institutionName:string;countryCode:string;countryName:string;rorId:string}
export interface AffiliationListEditor {title:string;kind:AffiliationListKind;rows:AffiliationListRow[];save(rows:AffiliationListRow[]):Promise<{ok:boolean;message:string}>;cancel():void}
type Presenter=(editor:AffiliationListEditor)=>{close():void}|null;
const empty:WorkAffiliation={institutions:[],countries:[],evidence:[],manualEdited:false};
const country=(value:string)=>/^[a-z]{2}$/i.test(value.trim())?value.trim().toUpperCase():value.trim();
const countryOf=(record:AffiliationRecord)=>country(record.countryCode||record.countryName||'');
export function createManualAffiliationList(storage:StorageService,zotero:RuntimeZotero,present?:Presenter){
 const active=new Set<string>();
 return async(item:ItemRef,kind:AffiliationListKind,ctx:JobContext):Promise<{ok:boolean;message:string}>=>{
  const store=storage.affiliations;if(!store)return{ok:false,message:'机构与国家存储不可用'};
  const key=item.libraryId+'/'+item.itemKey;if(active.has(key))return{ok:false,message:'请先关闭这篇文献已打开的国家或机构列表'};
  active.add(key);
  try{
   const identity=(await storage.resolveIdentity(item,ctx)).value;if(!identity)return{ok:false,message:'无法读取条目身份'};
   const loaded=await store.readAffiliation(item,ctx);if(loaded.error)return{ok:false,message:loaded.error.message};
   const original=loaded.value??empty,before=JSON.stringify(original);
   const values=[...new Set([...original.countries.map(country),...original.institutions.map(countryOf)].filter(Boolean))];
   const rows:AffiliationListRow[]=kind==='country'?values.map(value=>({originalKey:value,institutionName:'',countryCode:/^[A-Z]{2}$/.test(value)?value:'',countryName:/^[A-Z]{2}$/.test(value)?'':value,rorId:''})):original.institutions.map((record,index)=>({originalKey:String(index),institutionName:record.institutionName,countryCode:record.countryCode??'',countryName:record.countryName??'',rorId:record.rorId??''}));
   return await new Promise(resolve=>{
    let done=false,saving=false,dialog:{close():void}|null=null;
    const finish=(result:{ok:boolean;message:string})=>{if(done)return;done=true;ctx.signal.removeEventListener('abort',cancel);resolve(result);dialog?.close()};
    const cancel=()=>finish({ok:false,message:'已关闭列表，未保存修改'});
    const editor:AffiliationListEditor={title:identity.title??'',kind,rows,cancel,async save(input){
     if(done||saving)return{ok:false,message:'列表已关闭或正在保存'};saving=true;
     try{
      throwIfAborted(ctx.signal);const currentIdentity=(await storage.resolveIdentity(item,ctx)).value;
      if(!currentIdentity||currentIdentity.doi!==identity.doi)return{ok:false,message:'条目身份已变化，请重新打开列表'};
      const latest=await store.readAffiliation(item,ctx);if(latest.error)return{ok:false,message:latest.error.message};const current=latest.value??empty;
      if(JSON.stringify(current)!==before)return{ok:false,message:'国家或机构已在后台变化，请重新打开列表'};
      const cleaned=input.map(row=>({...row,institutionName:row.institutionName.trim(),countryCode:row.countryCode.trim().toUpperCase(),countryName:row.countryName.trim(),rorId:row.rorId.trim()}));
      for(const row of cleaned){if(row.countryCode&&!/^[A-Z]{2}$/.test(row.countryCode))throw Error('国家代码应为两个字母，也可留空并填写国家名称');if(row.rorId&&!/^https:\/\/ror\.org\/[a-z0-9]+$/i.test(row.rorId))throw Error('ROR 请填写 https://ror.org/ 开头的机构标识');}
      const provenance=createProvenance({provider:'manual-affiliation-list',fetchedAt:ctx.now(),method:'user-edited-affiliation'});
      let next:WorkAffiliation;
      if(kind==='country'){
       const selected=cleaned.filter(row=>row.countryCode||row.countryName),mapping=new Map(selected.filter(row=>row.originalKey).map(row=>[row.originalKey!,row]));
       const institutions=original.institutions.map(record=>{
        const previous=countryOf(record);if(!previous)return record;const row=mapping.get(previous);
        if(!row)return{...record,countryCode:null,countryName:null,provenance};
        if(country(row.countryCode||row.countryName)===previous)return record;
        return{...record,countryCode:row.countryCode||null,countryName:row.countryName||null,provenance};
       });
       next={...original,institutions,countries:[...new Set(selected.map(row=>country(row.countryCode||row.countryName)))],manualEdited:true,provenance};
      }else{
       const institutions:AffiliationRecord[]=[],seen=new Set<string>();
       for(const row of cleaned){
        if(!row.institutionName){if(row.countryCode||row.countryName||row.rorId)throw Error('请填写机构名称');continue;}
        const id=row.institutionName.toLowerCase()+'|'+(row.countryCode||row.countryName);if(seen.has(id))continue;seen.add(id);
        const previous=row.originalKey!==undefined?original.institutions[Number(row.originalKey)]:undefined;
        institutions.push({...previous,institutionName:row.institutionName,countryCode:row.countryCode||null,countryName:row.countryName||null,rorId:row.rorId||null,rawText:previous?.institutionName===row.institutionName?previous.rawText:null,isCorresponding:previous?.isCorresponding??null,provenance});
       }
       next={...original,institutions,countries:[...new Set([...original.countries,...institutions.map(countryOf)].filter(Boolean))],manualEdited:true,provenance};
      }
      throwIfAborted(ctx.signal);const written=await store.writeAffiliation(item,next,ctx);
      if(!written.value||!['written','skipped'].includes(written.value.status))return{ok:false,message:written.error?.message??written.value?.reason??'列表未保存'};
      throwIfAborted(ctx.signal);const check=(await store.readAffiliation(item,ctx)).value;
      if(JSON.stringify([check?.institutions,check?.countries])!==JSON.stringify([next.institutions,next.countries]))return{ok:false,message:'写回核验未通过'};
      const result={ok:true,message:kind==='country'?'国家列表已保存':'机构列表已保存'};finish(result);return result;
     }catch(error){return{ok:false,message:ctx.signal.aborted?'已停止':String((error as Error).message??error)}}finally{saving=false}
    }};
    ctx.signal.addEventListener('abort',cancel,{once:true});
    try{
     dialog=present?present(editor):zotero.getMainWindow?.()?.openDialog?.('chrome://paper-enricher/content/affiliation-list.xhtml','','chrome,centerscreen,resizable,dialog=no,width=850,height=580',editor) as unknown as {close():void}|null;
     if(!dialog)finish({ok:false,message:'无法打开列表窗口'});if(ctx.signal.aborted)cancel();
    }catch(error){finish({ok:false,message:String((error as Error).message??error)})}
   });
  }finally{active.delete(key)}
 };
}
