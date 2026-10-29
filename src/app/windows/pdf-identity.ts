import type {PdfIdentityIssue} from '../adapters/pdf-issues.js';
import type {PdfIdentityChoice} from '../adapters/pdf-identity-dialog.js';
interface Element{textContent:string|null;value:string;disabled?:boolean;addEventListener(type:string,fn:()=>void):void}
const win=globalThis as unknown as {document:{body:{scrollHeight:number};getElementById(id:string):Element|null};close():void;resizeTo(width:number,height:number):void;outerHeight:number;innerHeight:number;screen:{availWidth:number;availHeight:number};addEventListener(type:string,fn:(event:{key?:string})=>void):void;arguments?:Array<{issue:PdfIdentityIssue;choose(choice:PdfIdentityChoice,pdfTitle?:string):void;openPdf():Promise<void>}>};
const document=win.document;
win.addEventListener('DOMContentLoaded',()=>{
 const args=win.arguments?.[0];if(!args){win.close();return;}
 const text=(id:string,value:string)=>{document.getElementById(id)!.textContent=value;};
 text('item-title',args.issue.itemTitle);
 const title=document.getElementById('pdf-title')!;title.value=args.issue.pdfTitle;
 const split=document.getElementById('split')!;const update=()=>{split.disabled=!title.value.trim()};
 title.addEventListener('input',update);update();
 document.getElementById('open-pdf')!.addEventListener('click',()=>{void args.openPdf().catch(()=>text('status','无法打开 PDF，请从 Zotero 附件中打开'));});
 for(const choice of ['split','match','unknown'] as const)document.getElementById(choice)!.addEventListener('click',()=>args.choose(choice,title.value));
 const width=Math.min(760,win.screen.availWidth-60);
 win.resizeTo(width,Math.min(win.screen.availHeight-60,document.body.scrollHeight+28+win.outerHeight-win.innerHeight));
 win.addEventListener('keydown',event=>{if(event.key==='Escape')args.choose('unknown');});
});
