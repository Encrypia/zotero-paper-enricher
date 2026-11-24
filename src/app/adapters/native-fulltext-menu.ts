import type {JobContext} from '../../contracts/jobs.js';
import type {InstitutionAccess} from '../../ui/institution-access.js';
import type {RuntimeItem,RuntimeZotero} from '../runtime.js';
import {isSupportedItemType} from '../item-route.js';
import {openProgressWindow} from './progress-dialog.js';

/**
 * 条目右键「查找全文」的接线。
 *
 * 用插件自绘的进度窗口，而不是 Zotero 原生 ProgressQueue：
 * 原生窗口无法加行内按钮，用户遇到卡死时只能整个取消。
 */
export function bindNativeFulltextMenu(z:RuntimeZotero,access:InstitutionAccess,context:(id:string,signal:AbortSignal)=>JobContext):()=>void {
 const attachments=z.Attachments as {addAvailableFiles?(items:RuntimeItem[],options?:unknown):Promise<unknown>}|undefined;
 const original=attachments?.addAvailableFiles;
 if(!attachments||!original||!access.ensureFulltext)return()=>{};
 const ensure=access.ensureFulltext;
 let controller:AbortController|undefined,active:Promise<unknown>|undefined;

 const wrapped=async function(this:unknown,items:RuntimeItem[],options?:unknown):Promise<unknown>{
  const journals=items.filter(item=>!item.deleted&&isSupportedItemType(item.itemType));
  if(options!==undefined||!journals.length)return original.call(this,items,options);
  if(active){await active;if(attachments.addAvailableFiles!==wrapped)return;return wrapped.call(this,items,options)}
  const run=new AbortController();controller=run;
  const dialog=openProgressWindow(z,'查找全文');
  const ctx=context(`paper-enricher-find-file-${Date.now()}`,run.signal);
  active=(async()=>{
   for(const item of journals)dialog.addRow({id:item.id,label:String(item.getField('title')??'')});
   for(const [index,item] of journals.entries()){
    if(run.signal.aborted)break;
    // 用户点了某行的 ×：跳过该条
    const cancelledId=dialog.takeCancelled();
    if(cancelledId!==null){
     dialog.updateRow(cancelledId,'failed','已取消');
     if(cancelledId===item.id)continue;
    }
    if(dialog.isCancelled()){run.abort();break}
    try{
     // 同一时刻只有这一条处于“Zotero 窗口打开中”。
     dialog.updateRow(item.id,'pending','已在Zotero窗口打开');
     const result=await Promise.race([
      ensure({libraryId:item.libraryID,itemKey:item.key},ctx,{number:index+1,total:journals.length}),
      (async()=>{for(;;){await new Promise(r=>setTimeout(r,250));if(dialog.takeCancelled()===item.id||dialog.isCancelled())return {status:'cancelled',ok:false,added:false,message:'',pending:false,__cancelled:true}}})() as Promise<never>,
     ]) as {ok?:boolean;added?:boolean;message?:string;pending?:boolean;__cancelled?:boolean};
     if((result as {__cancelled?:boolean}).__cancelled){dialog.updateRow(item.id,'failed','');continue}
     if(result.pending===true)dialog.updateRow(item.id,'pending','已在外部浏览器打开');
     else if(result.ok===true)dialog.updateRow(item.id,'ok','已完成');
     else dialog.updateRow(item.id,'failed','');
    }catch{
     if(!run.signal.aborted)dialog.updateRow(item.id,'failed','');
    }
   }
   dialog.finish();
   const others=items.filter(item=>!journals.includes(item));
   if(others.length&&!run.signal.aborted)await original.call(this,others);
  })();
  try{return await active}finally{active=undefined;controller=undefined}
 };
 attachments.addAvailableFiles=wrapped;
 return()=>{controller?.abort();if(attachments.addAvailableFiles===wrapped)attachments.addAvailableFiles=original};
}
