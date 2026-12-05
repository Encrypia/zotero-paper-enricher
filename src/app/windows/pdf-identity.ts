import type {PdfIdentityIssue} from '../adapters/pdf-issues.js';
import type {PdfIdentityChoice} from '../adapters/pdf-identity-dialog.js';

interface Element{textContent:string|null;value:string;disabled?:boolean;addEventListener(type:string,fn:()=>void):void}
export interface PdfIdentityWindow {
 document:{body:{scrollHeight:number};getElementById(id:string):Element|null};
 close():void;
 resizeTo(width:number,height:number):void;
 outerHeight:number;
 innerHeight:number;
 screen:{availWidth:number;availHeight:number};
 addEventListener(type:string,fn:(event:{key?:string})=>void):void;
 confirm?(message:string):boolean;
 arguments?:Array<{issue:PdfIdentityIssue;choose(choice:PdfIdentityChoice,pdfTitle?:string):void;openPdf():Promise<void>}>;
}

/**
 * 「PDF 标题确认」窗口。
 *
 * 三个要点：
 * - 「标题不符」不再因为解析标题为空而变灰 —— 空标题下点它会提示先填题名（拆分要用它给新条目命名），
 *   而不是一个点不动的按钮；
 * - 新增「PDF损坏」：确认后把附件移到回收站（可撤销），随后由主流程清掉核对记录并重新取全文；
 * - 关窗 / Esc 仍然是「保持现状」。
 */
export function mountPdfIdentityWindow(win:PdfIdentityWindow):void{
 const document=win.document;
 win.addEventListener('DOMContentLoaded',()=>{
  const args=win.arguments?.[0];
  if(!args){win.close();return;}
  const byId=(id:string)=>{const element=document.getElementById(id);if(!element)throw new Error(`缺少 #${id}`);return element;};
  const text=(id:string,value:string)=>{byId(id).textContent=value;};
  const confirm=(message:string)=>win.confirm?win.confirm(message):true;
  text('item-title',args.issue.itemTitle);
  const title=byId('pdf-title') as Element&{value:string};
  title.value=args.issue.pdfTitle;

  byId('open-pdf').addEventListener('click',()=>{void args.openPdf().catch(()=>text('status','无法打开 PDF，请从 Zotero 附件中打开'));});
  byId('match').addEventListener('click',()=>args.choose('match',title.value));
  byId('unknown').addEventListener('click',()=>args.choose('unknown',title.value));
  // 「稍后处理」：不产生结论，本次运行内重新排队（队列同时仍然只弹一个）。
  byId('defer').addEventListener('click',()=>args.choose('defer',title.value));
  byId('split').addEventListener('click',()=>{
   if(!title.value.trim()){
    text('status','标题不符需要填写 PDF 题名（拆分出的新条目用它命名）；如果这份 PDF 已损坏无法读取，请点「PDF损坏」。');
    return;
   }
   args.choose('split',title.value);
  });
  // 删除是不可逆操作的第一道闸：先问一次，用户确认才通知主流程。
  byId('broken').addEventListener('click',()=>{
   if(!confirm('确认删除此损坏PDF？'))return;
   args.choose('delete',title.value);
  });

  const width=Math.min(760,win.screen.availWidth-60);
  win.resizeTo(width,Math.min(win.screen.availHeight-60,document.body.scrollHeight+28+win.outerHeight-win.innerHeight));
  win.addEventListener('keydown',event=>{if(event.key==='Escape')args.choose('defer');});
 });
}

const runtime=globalThis as unknown as PdfIdentityWindow;
if(runtime.document)mountPdfIdentityWindow(runtime);
