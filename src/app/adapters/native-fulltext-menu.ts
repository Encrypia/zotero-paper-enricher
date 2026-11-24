import type {JobContext} from '../../contracts/jobs.js';
import type {InstitutionAccess} from '../../ui/institution-access.js';
import type {RuntimeItem,RuntimeZotero} from '../runtime.js';
import {isSupportedItemType} from '../item-route.js';

interface ProgressQueue {
 addRow(item:RuntimeItem):void;
 updateRow(id:number,status:number,message:string):void;
 addListener(event:'cancel',listener:()=>void):void;
 removeListener(event:'cancel',listener:()=>void):void;
 getDialog():{open():void};
}

export function bindNativeFulltextMenu(z:RuntimeZotero,access:InstitutionAccess,context:(id:string,signal:AbortSignal)=>JobContext):()=>void {
 const native=z as RuntimeZotero&{
  ProgressQueues?:{get(id:string):ProgressQueue|undefined;create(options:{id:string;title:string;columns:string[]}):ProgressQueue};
  ProgressQueue?:{ROW_SUCCEEDED:number;ROW_FAILED:number;ROW_PENDING?:number;ROW_RUNNING?:number};
 };
 const attachments=z.Attachments as {addAvailableFiles?(items:RuntimeItem[],options?:unknown):Promise<unknown>}|undefined;
 const original=attachments?.addAvailableFiles;
 if(!attachments||!original||!access.ensureFulltext)return()=>{};
 const ensure=access.ensureFulltext;
 let controller:AbortController|undefined,active:Promise<unknown>|undefined;
 const wrapped=async function(this:unknown,items:RuntimeItem[],options?:unknown):Promise<unknown>{
  const journals=items.filter(item=>!item.deleted&&isSupportedItemType(item.itemType));
  if(options!==undefined||!journals.length)return original.call(this,items,options);
  if(active){
   await active;
   if(attachments.addAvailableFiles!==wrapped)return;
   return wrapped.call(this,items,options);
  }
  const run=new AbortController();controller=run;
  const id='paper-enricher-find-file';
  const queue=native.ProgressQueues?.get(id)??native.ProgressQueues?.create({id,title:'pane.items.menu.findAvailableFile',columns:['general.item','attachment.fullText']});
  const cancel=()=>run.abort();queue?.addListener('cancel',cancel);
  const ctx=context(`${id}-${Date.now()}`,run.signal);
  active=(async()=>{
   for(const item of journals)queue?.addRow(item);
   queue?.getDialog().open();
   for(const [index,item] of journals.entries()){
    if(run.signal.aborted)break;
    try{
     const result=await ensure({libraryId:item.libraryID,itemKey:item.key},ctx,{number:index+1,total:journals.length});
     if(!run.signal.aborted){
      // 需要人工/外部浏览器处理的条目：标为 pending（转圈），不要显示红色失败。
      const needsHuman=result.pending===true;
      const pending=native.ProgressQueue?.ROW_PENDING??native.ProgressQueue?.ROW_RUNNING??0;
      const status=result.ok?(native.ProgressQueue?.ROW_SUCCEEDED??4):needsHuman?pending:(native.ProgressQueue?.ROW_FAILED??3);
      // 只保留两条有意义的文案，其它留空（Zotero 自己的提示不受影响）。
      const text=needsHuman?'已在外部浏览器打开':result.ok?'已在Zotero窗口打开':'';
      queue?.updateRow(item.id,status,text);
     }
    }catch{
     if(!run.signal.aborted)queue?.updateRow(item.id,native.ProgressQueue?.ROW_FAILED??3,'全文下载失败');
    }
   }
   const others=items.filter(item=>!journals.includes(item));
   if(others.length&&!run.signal.aborted)await original.call(this,others);
  })();
  try{return await active}finally{queue?.removeListener('cancel',cancel);active=undefined;controller=undefined}
 };
 attachments.addAvailableFiles=wrapped;
 return()=>{controller?.abort();if(attachments.addAvailableFiles===wrapped)attachments.addAvailableFiles=original};
}
