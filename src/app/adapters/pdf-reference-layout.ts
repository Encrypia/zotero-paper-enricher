import type {WorkIdentity} from '../../contracts/identity.js';
import type {RuntimeZotero} from '../runtime.js';
import type {AttachmentRef} from '../../contracts/fulltext.js';
import type {JobContext} from '../../contracts/jobs.js';
import type {PdfLine,ReferenceLayout} from '../reference-layout.js';
import {referenceHeading,normalizeReferenceText,referenceDois} from '../reference-layout.js';
import {TaskCancelledError,sleepWithSignal} from '../../core/cancellation.js';
import {pdfModifiedTime,usablePdfTitle} from './pdf-verification.js';
interface Preview { _open(options:object):Promise<unknown>;uninit():void;_internalReader?:{_primaryView?:{_iframeWindow?:Viewer}} }
interface Viewer {PDFViewerApplication?:{pagesCount:number;pdfDocument?:unknown};eval(code:string):Promise<unknown>}
interface Browser {setAttribute(k:string,v:string):void;contentWindow?:{wrappedJSObject?:{createReader?:unknown}};remove():void}
interface LayoutWorker {postMessage(value:unknown):void;terminate():void;onmessage:((event:{data:{id:number;value?:unknown;error?:string}})=>void)|null;onerror:((event:{message?:string})=>void)|null}
export function createPdfReferenceLayoutSource(zotero:RuntimeZotero,workerUrl='chrome://paper-enricher/content/reference-layout-worker.js',onMismatch?:(attachment:AttachmentRef,identity:WorkIdentity,title:string,doi:string|null,ctx:JobContext)=>Promise<string>,onVerified?:(attachment:AttachmentRef,identity:WorkIdentity,ctx:JobContext)=>Promise<void>,isVerified?:(attachment:AttachmentRef,identity:WorkIdentity)=>Promise<boolean>){
 const verifications=new WeakMap<AbortSignal,Map<string,ReferenceLayout>>();
 return async(attachment:AttachmentRef,ctx:JobContext,identity?:WorkIdentity,headerOnly=false):Promise<ReferenceLayout>=>{
  if(ctx.signal.aborted)throw new TaskCancelledError();
  const verificationKey=JSON.stringify([attachment,identity?.title,identity?.doi,await pdfModifiedTime(zotero,attachment)]);let cached=verifications.get(ctx.signal)?.get(verificationKey);
  if((!cached||cached.identityMatched===false)&&identity&&await isVerified?.(attachment,identity)){
   if(ctx.signal.aborted)throw new TaskCancelledError();
   cached={references:[],complete:false,pagesRead:0,note:'复用已确认的 PDF 对应关系',identityMatched:true,identityNote:'PDF 对应关系已确认'};
   let map=verifications.get(ctx.signal);if(!map){map=new Map();verifications.set(ctx.signal,map)}map.set(verificationKey,cached);
  }
  if(ctx.signal.aborted)throw new TaskCancelledError();
  if(cached&&(headerOnly||cached.identityMatched===false))return cached;
  const runtime=zotero as RuntimeZotero&{Reader?:{openPreview(id:number,browser:Browser):Promise<Preview>}};
  const win=zotero.getMainWindow?.() as unknown as {ChromeWorker:new(url:string)=>LayoutWorker;document:{createXULElement(tag:string):Browser;documentElement:{appendChild(node:Browser):void}}};
  const item=await zotero.Items?.getByLibraryAndKeyAsync(attachment.libraryId,attachment.itemKey);
  if(!item||!runtime.Reader||!win?.ChromeWorker)throw Error('PDF 页面读取通道不可用');
  const browser=win.document.createXULElement('browser');browser.setAttribute('type','content');browser.setAttribute('style','position:fixed;left:-10000px;top:0;width:800px;height:1000px');browser.setAttribute('src','resource://zotero/reader/reader.html');
  const worker=new win.ChromeWorker(workerUrl);let reader:Preview|undefined,sequence=0;
  const requests=new Map<number,{resolve(v:unknown):void;reject(e:Error):void}>();
  worker.onmessage=({data})=>{const request=requests.get(data.id);if(!request)return;requests.delete(data.id);data.error?request.reject(Error(data.error)):request.resolve(data.value)};
  worker.onerror=e=>{for(const r of requests.values())r.reject(Error(e.message??'PDF 排版线程失败'));requests.clear()};
  const abort=()=>{for(const r of requests.values())r.reject(new TaskCancelledError());requests.clear()};ctx.signal.addEventListener('abort',abort,{once:true});
  const rpc=<T>(method:string,args:unknown[])=>new Promise<T>((resolve,reject)=>{if(ctx.signal.aborted){reject(new TaskCancelledError());return}const id=++sequence;requests.set(id,{resolve:v=>resolve(v as T),reject});worker.postMessage({id,method,args})});
  const active=()=>{if(ctx.signal.aborted)throw new TaskCancelledError()};
  const wait=<T>(promise:Promise<T>):Promise<T>=>new Promise((resolve,reject)=>{if(ctx.signal.aborted){reject(new TaskCancelledError());return}const onAbort=()=>reject(new TaskCancelledError());ctx.signal.addEventListener('abort',onAbort,{once:true});promise.then(resolve,reject).finally(()=>ctx.signal.removeEventListener('abort',onAbort));});
  try{
   win.document.documentElement.appendChild(browser);
   for(let i=0;i<300&&!browser.contentWindow?.wrappedJSObject?.createReader;i++)await sleepWithSignal(50,ctx.signal);
   active();reader=await wait(runtime.Reader.openPreview(item.id,browser));await wait(reader._open({}));active();
   let viewer=reader._internalReader?._primaryView?._iframeWindow;
   for(let i=0;i<100&&!viewer?.PDFViewerApplication?.pagesCount;i++){await sleepWithSignal(50,ctx.signal);viewer=reader._internalReader?._primaryView?._iframeWindow;}
   const total=viewer?.PDFViewerApplication?.pagesCount;
   if(!viewer||!total)throw Error('PDF 页面尚未就绪');
   // A header-only cache is not a reference layout: never spread its empty
   // references/complete=false over the subsequent full parsing result.
   let evidence:Partial<ReferenceLayout>=cached?{identityMatched:cached.identityMatched,identityNote:cached.identityNote,documentTitle:cached.documentTitle}:{};
   if(identity&&!cached){
    const data=await wait(viewer.eval('PDFViewerApplication.pdfDocument._transport.messageHandler.sendWithPromise("GetPageData",{pageIndex:0})'));active();
    const front=await rpc<PdfLine[]>('page',[data,0]),text=front.map(line=>line.text).join(' '),normalized=normalizeReferenceText(text),title=normalizeReferenceText(identity.title??'');
    const info=await viewer.eval('PDFViewerApplication.pdfDocument.getMetadata().then(data=>({title:data.info.Title||""}))') as {title?:string};active();
    const documentTitle=typeof info?.title==='string'&&usablePdfTitle(info.title)?info.title:'';evidence.documentTitle=documentTitle;
    const doi=identity.doi?.toLowerCase(),printed=referenceDois(text);
    const titleMatch=title.length>=20&&(normalized.includes(title)||normalizeReferenceText(documentTitle)===title);
    const words=[...new Set((identity.title??'').normalize('NFKD').toLowerCase().match(/[a-z]{4,}/g)??[])].filter(word=>!['with','from','using','based','their','this','that','into'].includes(word));
    const approximate=words.length>=5&&words.filter(word=>normalized.includes(word)).length/words.length>=0.9;
    evidence.identityMatched=Boolean(doi&&printed.includes(doi)||titleMatch||approximate);
    evidence.identityNote=evidence.identityMatched?'PDF 题名或 DOI 对应当前条目':`PDF 首页题名和 DOI 无法与当前条目核实，未写入排序${documentTitle?'；PDF 题名：'+documentTitle:''}`;
    if(evidence.identityMatched&&onVerified){await onVerified(attachment,identity,ctx);active();}
       if(evidence.identityMatched===false&&onMismatch&&documentTitle.trim().length>=5){active();evidence.identityNote=await onMismatch(attachment,identity,documentTitle,printed.length===1?printed[0]!:null,ctx);active();}
    const summary:ReferenceLayout={references:[],complete:false,pagesRead:1,note:'PDF 身份核对',...evidence};let map=verifications.get(ctx.signal);if(!map){map=new Map();verifications.set(ctx.signal,map)}map.set(verificationKey,summary);
   }
   if(headerOnly||evidence.identityMatched===false)return {references:[],complete:false,pagesRead:1,note:'PDF 身份核对',...evidence};
   const pages:PdfLine[][]=[];let parsedTail:ReferenceLayout|null=null;
   for(let page=total-1;page>=0;page--){active();ctx.reportProgress({currentLabel:`参考文献排序 · PDF 第 ${page+1}/${total} 页`});
    const data=await wait(viewer.eval(`PDFViewerApplication.pdfDocument._transport.messageHandler.sendWithPromise("GetPageData",{pageIndex:${page}})`));active();
    const lines=await rpc<PdfLine[]>('page',[data,page]);pages.push(lines);
    if(lines.some(l=>referenceHeading(l.text)))break;
    // Some APL papers have no heading; a complete tail bibliography does not require reading earlier body pages.
    if(pages.length===1){const tail=await rpc<ReferenceLayout>('finish',[pages]);if(tail.complete&&tail.references.length>=2){parsedTail=tail;break}}
    await sleepWithSignal(1,ctx.signal);
   }
   const result=parsedTail??await rpc<ReferenceLayout>('finish',[pages]);
   return {...result,...evidence};

  }finally{ctx.signal.removeEventListener('abort',abort);abort();worker.terminate();try{reader?.uninit()}catch{}finally{browser.remove()}}
 };
}
