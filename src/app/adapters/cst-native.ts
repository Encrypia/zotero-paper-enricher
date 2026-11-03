import type {RuntimeItem,RuntimeZotero} from '../runtime.js';
import type {ItemRef} from '../../contracts/identity.js';
import {normalizeDoi} from '../../modules/storage/index.js';
import {primaryLocalPdf} from './primary-pdf.js';
import {cstPublisher,publisherUrlAllowed,signedPdfExpired,type CstPublisher} from './cst-policy.js';
import type {CstCipher,createCstVault} from './cst-vault.js';
import type {CstGateway,CstAttempt} from './cst-batch.js';

interface Actor {sendQuery(name:string,data?:unknown):Promise<unknown>}
interface Browser {currentURI?:{spec:string};browsingContext?:{currentWindowGlobal?:{getActor(name:string):Actor}};addEventListener?(name:string,listener:()=>void):void}
interface Viewer {closed:boolean;focus():void;close():void;browser?:Browser;document:{title:string;querySelector(selector:string):Browser|null}}
interface Request {
 open(method:string,url:string,async:boolean):void;setOriginAttributes(attributes:{userContextId:number}):void;send():void;abort():void;
 responseType:string;timeout:number;status:number;response:ArrayBuffer;responseURL:string;
 onload:(()=>void)|null;onerror:(()=>void)|null;ontimeout:(()=>void)|null;onprogress:((event:{loaded:number;total:number})=>void)|null;
}
interface NativeHost {
 ChromeUtils:{registerWindowActor(name:string,options:unknown):void;unregisterWindowActor(name:string):void};
 Cc:Record<string,{getService(iid:unknown):CstCipher}>;Ci:{nsISecretDecoderRing:unknown};
 XMLHttpRequest:new()=>Request;
 IOUtils:{write(path:string,data:Uint8Array):Promise<unknown>;remove(path:string,options?:unknown):Promise<unknown>};
 PathUtils:{join(...paths:string[]):string};
}
type NativeZotero=RuntimeZotero&{
 openInViewer(url:string,options:{allowJavaScript:boolean;userContextId:number}):Viewer;
 HTTP:{newCookieContext():{id:number;dispose():void}};
 getTempDirectory():{path:string};
 Attachments:{importFromFile(options:{file:string;parentItemID:number;title:string;contentType:string}):Promise<RuntimeItem>};
 Fulltext?:IndexApi;FullText?:IndexApi;
};
interface IndexApi {indexItems:(ids:number[]|number,...args:unknown[])=>Promise<unknown>;queueItem:(item:RuntimeItem,...args:unknown[])=>Promise<unknown>}
interface Page {url:string;title:string;doi:string;pdfUrls:string[];challenge:boolean;passwordForm:boolean;trustedIdp:boolean}
const ACTOR='PaperEnricherCst';
const nativeHost=(z:RuntimeZotero)=>z.getMainWindow?.() as unknown as NativeHost;
export function cstNativeCipher(z:RuntimeZotero):CstCipher|null {
 try{const host=nativeHost(z);return host.Cc['@mozilla.org/security/sdr;1']!.getService(host.Ci.nsISecretDecoderRing)}catch{return null}
}
/** basicViewer normally replaces its title on navigation; restore the task identity after that handler. */
const viewerTitles=new WeakMap<Viewer,{browser:Browser|null;title:string}>();
export function bindCstViewerTitle(viewer:Viewer,number:number,label:string):void{
 let state=viewerTitles.get(viewer);if(!state){state={browser:null,title:''};viewerTitles.set(viewer,state)}state.title=`${number}. ${label}`;
 const current=state,apply=()=>{if(!viewer.closed)viewer.document.title=current.title};
 apply();const browser=viewer.browser??viewer.document.querySelector('browser');if(browser&&state.browser!==browser){state.browser=browser;browser.addEventListener?.('pagetitlechanged',apply)}
}
const abortCheck=(signal:AbortSignal)=>{if(signal.aborted)throw Error('已停止')};
const delay=(signal:AbortSignal,ms:number)=>new Promise<void>((resolve,reject)=>{
 if(signal.aborted){reject(Error('已停止'));return}const onAbort=()=>{clearTimeout(timer);reject(Error('已停止'))};
 const timer=setTimeout(()=>{signal.removeEventListener('abort',onAbort);resolve()},ms);signal.addEventListener('abort',onAbort,{once:true});
});

/** Native XHR avoids Zotero.HTTP's unconditional logging of signed PDF query strings. */
export async function cstBinaryRequest(host:Pick<NativeHost,'XMLHttpRequest'>,url:string,userContextId:number,signal:AbortSignal):Promise<{status:number;bytes:Uint8Array;url:string}>{
 abortCheck(signal);
 return new Promise((resolve,reject)=>{
  const xhr=new host.XMLHttpRequest();let settled=false;
  const finish=(error?:Error)=>{if(settled)return;settled=true;signal.removeEventListener('abort',cancel);xhr.onload=xhr.onerror=xhr.ontimeout=null;xhr.onprogress=null;if(error)reject(error);else resolve({status:xhr.status,bytes:new Uint8Array(xhr.response??new ArrayBuffer(0)),url:xhr.responseURL})};
  const cancel=()=>{xhr.abort();finish(Error('已停止'))};
  try{
   xhr.open('GET',url,true);xhr.setOriginAttributes({userContextId});xhr.responseType='arraybuffer';xhr.timeout=45000;
   xhr.onload=()=>finish();xhr.onerror=()=>finish(Error('下载请求失败'));xhr.ontimeout=()=>finish(Error('下载请求超时'));
   xhr.onprogress=event=>{if(event.loaded>100*1024*1024){xhr.abort();finish(Error('PDF 超过 100MB，需手动处理'))}};
   signal.addEventListener('abort',cancel,{once:true});if(signal.aborted){cancel();return}xhr.send();
  }catch{finish(Error('下载接口不可用'))}
 });
}

/** Prevent import's automatic text indexing for this parent only; other items keep their normal behaviour. */
export async function cstImportWithoutIndex(z:RuntimeZotero,parent:RuntimeItem,path:string,signal:AbortSignal):Promise<RuntimeItem>{
 const native=z as NativeZotero,full=native.Fulltext??native.FullText;if(!full)throw Error('无法隔离自动正文索引，未导入');
 const index=full.indexItems,queue=full.queueItem;
 const belongs=(id:number)=>{const item=z.Items?.get(id);return !!item&&item.parentItemID===parent.id};
 const guardedIndex:IndexApi['indexItems']=async(ids,...args)=>{const rest=(Array.isArray(ids)?ids:[ids]).filter(id=>!belongs(id));if(rest.length)return index.call(full,rest,...args);return undefined};
 const guardedQueue:IndexApi['queueItem']=async(item,...args)=>{if(item.parentItemID!==parent.id)return queue.call(full,item,...args);return undefined};
 full.indexItems=guardedIndex;full.queueItem=guardedQueue;
 try{abortCheck(signal);return await native.Attachments.importFromFile({file:path,parentItemID:parent.id,title:'全文 PDF',contentType:'application/pdf'})}
 finally{if(full.indexItems===guardedIndex)full.indexItems=index;if(full.queueItem===guardedQueue)full.queueItem=queue}
}

export function createCstNativeGateway(z:RuntimeZotero,vault:ReturnType<typeof createCstVault>):CstGateway{
 let context:{id:number;dispose():void}|null=null,viewer:Viewer|null=null,registered=false,current:ItemRef|null=null,publisher:CstPublisher|null=null,disposed=false;
 const host=()=>nativeHost(z),native=z as NativeZotero,attemptedLogins=new Set<string>(),confirmedProviders=new Set<string>();
 const init=()=>{if(disposed)throw Error('已停止');if(!registered){host().ChromeUtils.registerWindowActor(ACTOR,{child:{esModuleURI:'chrome://paper-enricher/content/cst-access-child.mjs'},allFrames:false,matches:['https://*/*']});registered=true}context??=native.HTTP.newCookieContext()};
 const actor=()=>{const b=viewer?.browser??viewer?.document.querySelector('browser');return b?.browsingContext?.currentWindowGlobal?.getActor(ACTOR)};
 const inspect=async():Promise<Page|null>=>{try{return await actor()?.sendQuery('inspect',{pdfSelectors:publisher?.pdfSelectors??[]}) as Page??null}catch{return null}};
 const open=(doi:string)=>{init();viewer?.close();viewer=native.openInViewer('https://doi.org/'+doi,{allowJavaScript:true,userContextId:context!.id})};
 return{
  async attempt(ref,signal,confirmed,position){
   const item=await z.Items?.getByLibraryAndKeyAsync(ref.libraryId,ref.itemKey);abortCheck(signal);
   const label=item?item.getField('title'):ref.itemKey;
   const result=(status:CstAttempt['status'],message:string):CstAttempt=>({status,label,provider:publisher?.label??'',message});
   if(!item||item.deleted||item.itemType!=='journalArticle')return result('skipped','不支持非期刊论文');
   await (item as RuntimeItem&{loadDataType?(type:string):Promise<void>}).loadDataType?.('childItems');
   if(await primaryLocalPdf(z,item))return result('existing','已有本地 PDF');
   const doi=normalizeDoi(item.getField('DOI'));publisher=doi?cstPublisher(doi):null;
   if(!doi||!publisher)return result('failed',doi?'尚无此出版社的 CST 适配入口':'缺少有效 DOI');
   const same=current?.libraryId===ref.libraryId&&current.itemKey===ref.itemKey;
   if(!same||!viewer||viewer.closed){current={...ref};open(doi)}
   if(confirmed&&same){confirmedProviders.add(publisher.id);attemptedLogins.clear()}
   let page:Page|null=null,sawIdp=false;
   for(let step=0;step<12;step++){
    if(viewer&&(viewer.browser??viewer.document.querySelector('browser')))bindCstViewerTitle(viewer,position?.number??1,label);
    abortCheck(signal);page=await inspect();
    if(page?.challenge)return result('paused','请在认证窗口手动完成验证码或人机验证，再点击“认证完成后继续”');
    if(page?.trustedIdp){
     sawIdp=true;let secret=null;try{secret=vault.read()}catch{}
     if(secret?.autoLogin&&!attemptedLogins.has(new URL(page.url).origin)){
      attemptedLogins.add(new URL(page.url).origin);await actor()?.sendQuery('fillCst',{account:secret.account,password:secret.password});
     }else return result('paused','请完成 CSTCloud 机构登录或二次认证，再继续');
    }else if(page&&publisherUrlAllowed(page.url,publisher)){
     if(sawIdp)confirmedProviders.add(publisher.id);
     if(page.pdfUrls.length&&confirmedProviders.has(publisher.id))break;
     if(!confirmedProviders.has(publisher.id)){
      const route=await actor()?.sendQuery('chooseCst',{allowedHosts:publisher.hosts}) as {status:string}|undefined;
      if(!route||route.status==='not_found')return result('paused','请通过 CSTCloud 完成该出版社机构认证，然后点击“认证完成后继续”');
     }else if(step>2)return result('paused','尚未找到 PDF 下载入口，请确认机构权限或在窗口中打开论文详情页');
    }
    await delay(signal,750);
   }
   abortCheck(signal);
   if(!page||!publisherUrlAllowed(page.url,publisher))return result('paused','认证尚未完成，请在窗口检查 CSTCloud 入口');
   const pageDoi=normalizeDoi(page.doi);
   if(pageDoi!==doi)return result('paused',pageDoi?'页面 DOI 与原条目不同，未下载':'页面未提供可核对 DOI，需人工确认原文入口');
   const pdf=page.pdfUrls.find(url=>publisherUrlAllowed(url,publisher!)&&!signedPdfExpired(url));
   if(!pdf)return result('paused','没有可用 PDF 链接，请重新打开该论文下载入口后继续');
   const response=await cstBinaryRequest(host(),pdf,context!.id,signal);abortCheck(signal);
   if(response.status===403||response.status===429||response.status===401)return result('paused',`出版社返回 ${response.status}；请在同一认证窗口处理验证或稍后继续`);
   const bytes=response.bytes;
   if(response.status<200||response.status>=300||!publisherUrlAllowed(response.url,publisher)||bytes.length<5||[37,80,68,70,45].some((v,i)=>bytes[i]!==v))return result('paused','下载结果不是有效 PDF，未写入附件；请在认证窗口检查权限');
   // Recheck after the network request, including edits performed in another window.
   await (item as RuntimeItem&{loadDataType?(type:string):Promise<void>}).loadDataType?.('childItems');
   if(await primaryLocalPdf(z,item))return result('existing','已由其他操作添加 PDF');
   if(item.deleted||normalizeDoi(item.getField('DOI'))!==doi)return result('paused','条目标识已变更，未写入附件');
   const temp=host().PathUtils.join(native.getTempDirectory().path,`paper-enricher-cst-${item.id}-${Date.now()}.pdf`);
   try{await host().IOUtils.write(temp,bytes);abortCheck(signal);await cstImportWithoutIndex(z,item,temp,signal)}
   finally{await host().IOUtils.remove(temp,{ignoreAbsent:true}).catch(()=>{})}
   return result('saved','PDF 已保存到原条目下');
  },
  openVerification(){if(!viewer||viewer.closed)throw Error('请先开始查找选中文献或收藏夹全文');viewer.focus()},
  dispose(){disposed=true;viewer?.close();context?.dispose();context=null;if(registered){host().ChromeUtils.unregisterWindowActor(ACTOR);registered=false}},
 };
}
