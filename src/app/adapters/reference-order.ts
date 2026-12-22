import type {ReferenceLayout,PdfReference} from '../reference-layout.js';
import type {ReferenceMatch} from './reference-matcher.js';
import type {AttachmentRef} from '../../contracts/fulltext.js';
import type {JobContext} from '../../contracts/jobs.js';
import type {WorkIdentity,ItemRef} from '../../contracts/identity.js';
import {createWorkIdentity} from '../../contracts/identity.js';
import type { CitationsService } from '../../contracts/services.js';
import type { StorageService, StoredCitationGraph } from '../../contracts/storage.js';
import type { FulltextGateway } from '../../modules/fulltext/index.js';
import { createProvenance } from '../../contracts/provenance.js';
import { succeeded, cancelled } from '../../contracts/results.js';
import { TaskCancelledError } from '../../core/cancellation.js';
import {extractDoiCandidates} from '../../modules/storage/index.js';
import { citationOrderBlocked } from '../../contracts/citations.js';

/** Parse only explicitly numbered reference blocks. Unresolved positions stay null. */
export function numberedReferenceDois(text:string): Array<string|null>|null {
  const lines=text.replace(/\r\n?/g,'\n').split('\n');
  let start=lines.findIndex(line=>/^\s*(?:\d+[. ]+)?(?:references|bibliography|literature cited|参考文献)\s*[:：]?\s*$/i.test(line));
  if(start<0)return null;
  const blocks=new Map<number,string>();
  let current:number|null=null;
  for(const line of lines.slice(start+1)) {
    if(/^\s*(?:appendix|acknowledg(?:e)?ments?|supporting information|supplementary material)\b/i.test(line))break;
    const match=/^\s*(?:\[(\d{1,5})\]|(\d{1,5})[.)])\s+(.+)$/.exec(line);
    if(match){
      const number=Number(match[1]??match[2]);
      if(number!==blocks.size+1)return null; // reordered columns/duplicate numbers: do not guess
      current=number;blocks.set(number,match[3]!);
    }else if(current!==null)blocks.set(current,blocks.get(current)!+' '+line.trim());
  }
  if(!blocks.size)return null;
  return [...blocks.values()].map(block=>{
    const dois=extractDoiCandidates(block);
    return dois.length===1?dois[0]!:null;
  });
}

export function applyReferenceOrder(graph:StoredCitationGraph, numbered:Array<string|null>):StoredCitationGraph|null {
  const count=graph.counts.find(value=>value.count!==null)?.count;
  if(count!==null&&count!==undefined&&count!==numbered.length)return null;
  const known=new Set(graph.edges.map(edge=>edge.citedWork.doi?.toLowerCase()).filter((doi):doi is string=>!!doi));
  const mapped=numbered.map(doi=>doi&&known.has(doi)?doi:null);
  const placed=new Set(mapped.filter((doi):doi is string=>!!doi));
  // Do not lose any cached DOI or claim an uncertain layout is the original order.
  if(!known.size||[...known].some(doi=>!placed.has(doi)))return null;
  return {...graph,referenceDoiList:mapped,unpositionedDois:[],referenceOrderConfirmed:true,
    edges:graph.edges.map(edge=>({...edge,referenceNumber:edge.citedWork.doi?mapped.indexOf(edge.citedWork.doi.toLowerCase())+1:undefined}))};
}

async function abortable<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{
  if(signal.aborted)throw new TaskCancelledError();
  return new Promise<T>((resolve,reject)=>{
    const abort=()=>reject(new TaskCancelledError());signal.addEventListener('abort',abort,{once:true});
    promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

export interface PdfReferenceOrderOptions {
 readLayout?:(attachment:AttachmentRef,ctx:JobContext,identity?:WorkIdentity)=>Promise<ReferenceLayout>;
 match?:(identity:WorkIdentity,refs:PdfReference[],known:string[],ctx:JobContext)=>Promise<ReferenceMatch>;
 /** 已核实的正文 PDF；多条 PDF 时排序按它读，而不是最佳附件。 */
 preferredAttachment?:(item:ItemRef)=>Promise<AttachmentRef|null>;
}
export function withPdfReferenceOrder<T extends CitationsService>(base:T,storage:StorageService,gateway:FulltextGateway,options:PdfReferenceOrderOptions={}):T {
  return {...base,async fetchEdges(identity,direction,budget,ctx){
    if(direction!=='references')return base.fetchEdges(identity,direction,budget,ctx);
    const before=await storage.readCitationSummary?.(identity,direction,ctx);
    const complete=before?.value && !before.value.pending && before.value.count!==null;
    const result=complete ? succeeded({identity,direction,edges:[],coverage:before.value!.coverage,budgetReached:false,
      provenance:createProvenance({provider:'citations',fetchedAt:ctx.now(),method:'api+checkpoint'})},createProvenance({provider:'citations',fetchedAt:ctx.now(),method:'api+checkpoint'})) : await base.fetchEdges(identity,direction,budget,ctx);
    if(ctx.signal.aborted)return cancelled();
    const summary=await storage.readCitationSummary?.(identity,direction,ctx);
    // '+' always takes precedence. No PDF read when interrupted or incomplete.
    if(!identity.item||!summary?.value||citationOrderBlocked(summary.value.pending,summary.value.coverage)||summary.value.count===0||summary.value.referenceOrderConfirmed)return result;
    const orderNote = (note:string) => ({...result,status:'partial' as const,note:`参考文献排序：${note}`});
    try{
      const attachments=await abortable(gateway.listLocalAttachments(identity.item!),ctx.signal);
      const preferred=await options.preferredAttachment?.(identity.item!);
      const pdf=(preferred
        ? attachments.find(value=>value.fileExists&&value.contentType==='application/pdf'&&value.attachment.libraryId===preferred.libraryId&&value.attachment.itemKey===preferred.itemKey)
        : undefined)??attachments.find(value=>value.fileExists&&value.contentType==='application/pdf');
      if(ctx.signal.aborted)return cancelled();
      if(!pdf)return orderNote('本地 PDF 附件不可用，保留 🟨');
      ctx.reportProgress({currentLabel:`${identity.title??identity.doi??'文献'} · 参考文献排序`});
      if(options.readLayout&&options.match){
       // 未勾选全文（skipPdfIdentity）时仍解析 PDF 条目，但不做条目身份比对。
       const layout=await abortable(options.readLayout(pdf.attachment,ctx,ctx.skipPdfIdentity?undefined:identity),ctx.signal);
       if(layout.identityMatched===false)return orderNote(layout.identityNote??'PDF 身份无法核实，未写入排序');
       if(!layout.complete)return orderNote(`${layout.note}，保留 🟨`);
       const saved=await storage.readCitationGraph(identity,direction,ctx);if(!saved.value)return orderNote('已有 DOI 缓存无法读取，保留 🟨');
       const known=[...new Set(saved.value.edges.map(e=>e.citedWork.doi).filter((v):v is string=>!!v))];
       if(layout.references.length>0&&layout.references.length<known.length)return orderNote(`PDF 仅识别 ${layout.references.length} 个编号，少于已保存的 ${known.length} 个 DOI，未覆盖原有数量与排序，保留 🟨`);
       const match=await options.match(identity,layout.references,known,ctx);
       if(ctx.signal.aborted)return cancelled();
       // Re-read after network matching; preserve all concurrent cached DOI additions.
       const current=await storage.readCitationGraph(identity,direction,ctx);if(!current.value)return orderNote('保存前无法复核缓存，保留 🟨');
        const live=await storage.readCitationSummary?.(identity,direction,ctx);if(live?.value&&citationOrderBlocked(live.value.pending,live.value.coverage))return orderNote('引文又有未完成分页，先继续 +');
       const placed=new Set(match.doiList.filter((d):d is string=>!!d));
       const unknown=[...new Set(current.value.edges.map(e=>e.citedWork.doi).filter((d):d is string=>!!d&&!placed.has(d)))];
       if(!placed.size&&known.length)return orderNote(`PDF ${match.doiList.length} 条，已有 ${unknown.length} 个 API DOI 均未定位，未覆盖原有数量与排序，保留 🟨`);
       const provenance=createProvenance({provider:'pdf-reference-order',fetchedAt:ctx.now(),method:'pdf-layout+api-verification'});
       // A numbered PDF alone does not locate any of the known API DOI records.
       // Keep * if every position is null despite a non-empty known DOI pool.
       const complete=layout.complete&&match.conflicts===0&&(match.doiList.some(Boolean)||known.length===0);
       const graph:StoredCitationGraph={...current.value,referenceDoiList:match.doiList,unpositionedDois:unknown,referenceOrderConfirmed:complete,
        counts:[{provider:'pdf-reference-order',count:match.doiList.length,fetchedAt:ctx.now()},...current.value.counts.filter(c=>c.provider!=='pdf-reference-order')],
        edges:[...match.doiList.flatMap((doi,index)=>doi?[{citingWork:identity,citedWork:createWorkIdentity({doi}),provenance,unresolved:false,unresolvedLabel:null,referenceNumber:index+1}]:[]),...unknown.map(doi=>({citingWork:identity,citedWork:createWorkIdentity({doi}),provenance,unresolved:false,unresolvedLabel:null}))]};
       const written=await storage.writeCitationGraph(graph,ctx,{checkpoint:true});
       if(!written.value||!['written','skipped'].includes(written.value.status))return orderNote('排序结果未能保存，保留 🟨');
       const note=`PDF ${match.doiList.length} 条，API 核实 ${match.doiList.filter(Boolean).length} 个 DOI，留空 ${match.doiList.filter(d=>!d).length} 个编号`;
       if(!match.doiList.some(Boolean)&&known.length)return orderNote(`${note}；已有 ${unknown.length} 个 API DOI 均未定位，保留 🟨`);
       return complete?{...result,note:`参考文献排序：已按 PDF 原文编号保存；${note}${unknown.length?'；另有 '+unknown.length+' 个 API DOI 未与 PDF 对应，单独保留':''}`} : orderNote(`${note}；${unknown.length} 个 API DOI 未定位、${match.conflicts} 处冲突，保留 🟨`);
      }
      const layer=await abortable(gateway.extractPdfText(pdf.attachment,null),ctx.signal);
      if(ctx.signal.aborted)return cancelled();
      if(!layer?.text)return orderNote('PDF 没有可读文本层，保留 🟨');
      if(layer.totalPages!==null&&layer.extractedPages!==null&&layer.extractedPages<layer.totalPages)return orderNote('PDF 文字未读取完整，保留 🟨');
      const numbered=numberedReferenceDois(layer.text);
      if(ctx.signal.aborted)return cancelled();
      if(!numbered)return orderNote('未识别到连续的参考文献编号，保留 🟨');
      const saved=await storage.readCitationGraph(identity,direction,ctx);
      if(!saved.value||ctx.signal.aborted)return result;
      const ordered=applyReferenceOrder(saved.value,numbered);
      if(!ordered)return orderNote('PDF 编号数量或 DOI 对应关系未能核实，保留 🟨');
      if(ctx.signal.aborted)return cancelled();
      const written=await storage.writeCitationGraph(ordered,ctx,{checkpoint:true});
      if(!written.value||!['written','skipped'].includes(written.value.status))return orderNote('排序结果未能保存，保留 🟨');
      return {...result,note:'参考文献排序：已按 PDF 原文编号保存'};
    }catch(error){if(ctx.signal.aborted)return cancelled();return orderNote('PDF 解析或缓存读写失败，保留 🟨');}
  }};
}
