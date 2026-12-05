import type {RuntimeZotero} from '../runtime.js';
import type {JobContext} from '../../contracts/jobs.js';
import type {PdfIdentityIssue} from './pdf-issues.js';
export type PdfIdentityChoice='split'|'match'|'unknown'|'delete'|'defer';
export type PdfIdentityAnswer=PdfIdentityChoice|{choice:PdfIdentityChoice;pdfTitle:string};
export type PdfIdentityPrompt=(issue:PdfIdentityIssue,ctx:JobContext)=>Promise<PdfIdentityAnswer>;
/** Non-modal: the user can inspect the PDF in Zotero before choosing. Closing means unknown. */
export function createPdfIdentityPrompt(zotero:RuntimeZotero):PdfIdentityPrompt{
 return (issue,ctx)=>new Promise(resolve=>{
  if(ctx.signal.aborted){resolve('unknown');return;}
  let dialog:({close():void;addEventListener(type:string,fn:(event?:{target?:{URL?:string}})=>void):void})|null=null,done=false;
  const finish=(choice:PdfIdentityChoice,pdfTitle?:string)=>{if(done)return;done=true;ctx.signal.removeEventListener('abort',abort);resolve(typeof pdfTitle==='string'?{choice,pdfTitle:pdfTitle.trim()}:choice);dialog?.close();};
  const abort=()=>finish('unknown');
  const args={issue,choose:finish,openPdf:async()=>{
   const pdf=await zotero.Items?.getByLibraryAndKeyAsync(issue.attachment.libraryId,issue.attachment.itemKey);
   if(!pdf||ctx.signal.aborted)return;
   const pane=zotero.getMainWindow?.()?.ZoteroPane as unknown as {viewAttachment(ids:number[]):Promise<unknown>};
   await pane?.viewAttachment([pdf.id]);
  }};
  ctx.signal.addEventListener('abort',abort,{once:true});
  try{
   dialog=zotero.getMainWindow?.()?.openDialog?.('chrome://paper-enricher/content/pdf-identity.xhtml','','chrome,centerscreen,resizable,dialog=no,width=760,height=280',args) as unknown as typeof dialog;
   if(!dialog){finish('unknown');return;}
   (dialog as {addEventListener(type:string,fn:(event?:{target?:{URL?:string}})=>void):void}).addEventListener('unload',event=>{if(event?.target?.URL==='about:blank')return;/* 关闭窗口默认「稍后处理」：本次运行重新排队，不直接放弃。 */finish('defer')});
   if(ctx.signal.aborted)abort();
  }catch(error){zotero.logError?.(error);finish('unknown');}
 });
}
