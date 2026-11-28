import type {RuntimeZotero} from '../runtime.js';
import type {ItemRef} from '../../contracts/identity.js';
import {createWorkIdentity} from '../../contracts/identity.js';
import type {StorageService,StoredCitationGraph} from '../../contracts/storage.js';
import type {JobContext} from '../../contracts/jobs.js';
import {createProvenance} from '../../contracts/provenance.js';
import {throwIfAborted} from '../../core/cancellation.js';
import {referenceOrderDraft,validateReferenceOrder,referenceDoi,type ReferenceOrderDraft} from '../../ui/reference-order.js';
import {articlePdf} from './primary-pdf.js';
import {createPdfIssueStore} from './pdf-issues.js';
import {readPreferredPdf} from './pdf-verification.js';
import {createReferenceMetadataReader,type ReferenceMetadata,type ReferenceMetadataField} from './reference-metadata.js';
import type {CitationDirection} from '../../contracts/citations.js';
import type {PrefAccess} from './prefs.js';
import {readJsonPref,writeJsonPref} from './prefs.js';
export interface ManualOrderResult{ok:boolean;message:string}
export interface ReferenceOrderEditor{title:string;direction?:CitationDirection;sorting?:boolean;confirmed?:boolean;fieldSelection?:ReferenceMetadataField[];saveFieldSelection?(fields:ReferenceMetadataField[]):void;draft:ReferenceOrderDraft;loadMetadata?(doi:string):Promise<ReferenceMetadata>;fillMetadata?(doi:string,fields:ReferenceMetadataField[],signal:AbortSignal):Promise<ReferenceMetadata>;flushMetadata?():void;save(draft:ReferenceOrderDraft,confirmed?:boolean):Promise<ManualOrderResult>;openPdf():Promise<void>;openDoi(doi:string):void;cancel():void}
export type ReferenceOrderPresenter=(editor:ReferenceOrderEditor)=>{close():void}|null;
function fingerprint(graph:StoredCitationGraph):string{return JSON.stringify([graph.referenceDoiList,graph.unpositionedDois,graph.referenceOrderConfirmed,graph.edges.map(edge=>[edge.citedWork.doi,edge.citingWork.doi,edge.referenceNumber]),graph.counts,graph.coverage])}
export function createManualReferenceOrder(storage:StorageService,zotero:RuntimeZotero,present?:ReferenceOrderPresenter,prefs?:PrefAccess){
 const active=new Set<string>();
 const readMetadata=createReferenceMetadataReader(zotero,prefs);
 return async(item:ItemRef,ctx:JobContext,direction:CitationDirection='references',sorting=false):Promise<ManualOrderResult>=>{
  const key=item.libraryId+'/'+item.itemKey+'/'+direction;if(active.has(key))return{ok:false,message:'这篇文献的列表窗口已打开'};
  active.add(key);
  try{
   throwIfAborted(ctx.signal);
   const identity=(await storage.resolveIdentity(item,ctx)).value;if(!identity)return{ok:false,message:'无法读取文献身份'};
   const original=(await storage.readCitationGraph(identity,direction,ctx)).value??{identity,direction,edges:[],counts:[],coverage:[],schemaVersion:'1.3.8'};
   const draft=direction==='references'?referenceOrderDraft(original):{slots:[...new Set(original.edges.map(edge=>referenceDoi(edge.citingWork.doi)).filter((doi):doi is string=>!!doi))],unplaced:[]};
   const works=new Map(original.edges.map(edge=>{const work=direction==='references'?edge.citedWork:edge.citingWork;return[work.doi,work]}));
   const before=fingerprint(original);
   return await new Promise<ManualOrderResult>(resolve=>{
    let done=false,saving=false,dialog:{close():void}|null=null;const metadataController=new AbortController();
    const finish=(result:ManualOrderResult)=>{if(done)return;done=true;metadataController.abort();readMetadata.flush();ctx.signal.removeEventListener('abort',abort);resolve(result);dialog?.close()};
    const abort=()=>finish({ok:false,message:direction==='references'?'已关闭参考文献列表，排序状态保持不变':'已关闭被引文献列表'});
    const seed=(doi:string)=>{const work=works.get(doi);return{title:work?.title??null,year:work?.year??null,journal:work?.journal.title??null}};
    const editor:ReferenceOrderEditor={title:identity.title??'',direction,sorting,confirmed:original.referenceOrderConfirmed===true,draft,cancel:abort,flushMetadata:readMetadata.flush,
     fieldSelection:prefs?readJsonPref<ReferenceMetadataField[]>(prefs,'ui.citationList.columns.'+direction,['title','journal','year']):undefined,
     saveFieldSelection:fields=>{if(prefs)writeJsonPref(prefs,'ui.citationList.columns.'+direction,fields)},loadMetadata:doi=>{
     const work=works.get(doi);
     return readMetadata(doi,item.libraryId,{...ctx,signal:metadataController.signal},{title:work?.title??null,year:work?.year??null,journal:work?.journal.title??null});
    },fillMetadata:async(doi,fields,signal)=>{
     const operation=new AbortController(),cancel=()=>operation.abort();metadataController.signal.addEventListener('abort',cancel,{once:true});signal.addEventListener('abort',cancel,{once:true});if(signal.aborted||metadataController.signal.aborted)cancel();
     try{return await readMetadata(doi,item.libraryId,{...ctx,signal:operation.signal},seed(doi),{remote:true,fields})}finally{metadataController.signal.removeEventListener('abort',cancel);signal.removeEventListener('abort',cancel)}
    },openDoi:doi=>zotero.launchURL?.('https://doi.org/'+doi),openPdf:async()=>{
     const parent=await zotero.Items?.getByLibraryAndKeyAsync(item.libraryId,item.itemKey);if(!parent)return;
     // 多条 PDF 时优先打开已核实的正文附件，而不是最佳附件。
     const preferred=prefs?await readPreferredPdf(zotero,createPdfIssueStore(prefs),item):null;
     const pdf=await articlePdf(zotero,parent,preferred);if(!pdf)throw Error('这篇文献没有可打开的正文 PDF');
     const pane=zotero.getMainWindow?.()?.ZoteroPane as unknown as {viewAttachment(ids:number[]):Promise<unknown>};await pane?.viewAttachment([pdf.id]);
    },save:async(input,confirmed=true)=>{
     if(direction!=='references')return{ok:false,message:'被引文献列表没有参考文献排序'};
     if(done||saving)return{ok:false,message:'排序窗口已关闭或正在保存'};saving=true;
     try{
      throwIfAborted(ctx.signal);const currentIdentity=(await storage.resolveIdentity(item,ctx)).value;
      if(!currentIdentity||currentIdentity.doi!==identity.doi)return{ok:false,message:'条目身份已变化，请重新打开排序窗口'};
      const current=(await storage.readCitationGraph(currentIdentity,'references',ctx)).value;
      if(!current||fingerprint(current)!==before)return{ok:false,message:'参考文献已在后台更新，请重新打开排序窗口'};
      const inputCopy={slots:[...input.slots],unplaced:[...input.unplaced]};validateReferenceOrder(current,inputCopy,confirmed);throwIfAborted(ctx.signal);
      const provenance=createProvenance({provider:'manual-reference-order',fetchedAt:ctx.now(),method:confirmed?'user-confirmed-reference-order':'user-unconfirmed-reference-order'});
      const graph:StoredCitationGraph={...current,referenceDoiList:inputCopy.slots,unpositionedDois:inputCopy.unplaced,referenceOrderConfirmed:confirmed,
       counts:[{provider:'manual-reference-order',count:inputCopy.slots.length,fetchedAt:ctx.now()},...current.counts.filter(count=>count.provider!=='manual-reference-order')],
       edges:[...inputCopy.slots.flatMap((doi,index)=>doi?[{citingWork:currentIdentity,citedWork:createWorkIdentity({doi}),provenance,unresolved:false,unresolvedLabel:null,referenceNumber:index+1}]:[]),...inputCopy.unplaced.map(doi=>({citingWork:currentIdentity,citedWork:createWorkIdentity({doi}),provenance,unresolved:false,unresolvedLabel:null}))]};
      const written=await storage.writeCitationGraph(graph,ctx);throwIfAborted(ctx.signal);
      if(!written.value||!['written','skipped'].includes(written.value.status))return{ok:false,message:written.error?.message??written.value?.reason??'排序未保存'};
      const check=await storage.readCitationGraph(currentIdentity,'references',ctx);throwIfAborted(ctx.signal);
      if(check.value?.referenceOrderConfirmed!==confirmed||JSON.stringify(check.value.referenceDoiList)!==JSON.stringify(inputCopy.slots))return{ok:false,message:'排序写回核验未通过'};
      const result={ok:true,message:confirmed?'已按手动顺序保存参考文献':'已保存参考文献并标为未确认 🟨'};finish(result);return result;
     }catch(error){return{ok:false,message:ctx.signal.aborted?'已取消排序':String((error as Error).message??error)}}finally{saving=false;}
    }};
    ctx.signal.addEventListener('abort',abort,{once:true});
    try{
     dialog=present?present(editor):zotero.getMainWindow?.()?.openDialog?.('chrome://paper-enricher/content/reference-order.xhtml','','chrome,centerscreen,resizable,dialog=no,width=1120,height=650',editor) as unknown as {close():void;addEventListener(type:string,fn:(event:{target?:{URL?:string}})=>void):void}|null;
     const view=dialog as {close():void;addEventListener?(type:string,fn:(event:{target?:{URL?:string}})=>void):void}|null;
     view?.addEventListener?.('unload',event=>{if(event.target?.URL!=='about:blank')abort()});
     if(!dialog)finish({ok:false,message:'无法打开排序窗口'});if(ctx.signal.aborted)abort();
    }catch(error){finish({ok:false,message:String((error as Error).message??error)})}
   });
  }finally{active.delete(key)}
 };
}
