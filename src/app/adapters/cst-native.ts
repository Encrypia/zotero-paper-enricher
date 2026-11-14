import type {RuntimeItem,RuntimeZotero} from '../runtime.js';
import type {ItemRef} from '../../contracts/identity.js';
import {normalizeDoi} from '../../modules/storage/index.js';
import {primaryLocalPdf} from './primary-pdf.js';
import {cstPublisher,publisherUrlAllowed,signedPdfExpired,automaticPdfDisabled,AUTOMATIC_PDF_DISABLED_MESSAGE,type CstPublisher} from './cst-policy.js';
import type {CstCipher,createCstVault} from './cst-vault.js';
import type {CstGateway,CstAttempt} from './cst-batch.js';
import {captureCstClickDownload,type CstClickCapture} from './cst-click-download.js';
import {mdpiFileResolver,frontiersRetryHooks} from './publisher-file-resolvers.js';

interface Actor {sendQuery(name:string,data?:unknown):Promise<unknown>}
interface Browser {currentURI?:{spec:string};browsingContext?:{currentWindowGlobal?:{getActor(name:string):Actor}};stop?():void;addEventListener?(name:string,listener:()=>void):void}
interface ChromeNode {setAttribute(name:string,value:string):void;appendChild(child:ChromeNode):void;addEventListener(name:string,listener:()=>void):void;remove():void}
interface Viewer {closed:boolean;focus():void;close():void;browser?:Browser;addEventListener?(name:string,listener:()=>void):void;removeEventListener?(name:string,listener:()=>void):void;document:{title:string;querySelector(selector:string):Browser|null;createXULElement?(name:string):ChromeNode;documentElement?:{appendChild(child:ChromeNode):void}}}
interface Request {
 open(method:string,url:string,async:boolean):void;setOriginAttributes(attributes:{userContextId:number}):void;send():void;abort():void;
 responseType:string;timeout:number;status:number;response:ArrayBuffer;responseURL:string;
 onload:(()=>void)|null;onerror:(()=>void)|null;ontimeout:(()=>void)|null;onprogress:((event:{loaded:number;total:number})=>void)|null;
}
interface NativeHost {
 ChromeUtils:{registerWindowActor(name:string,options:unknown):void;unregisterWindowActor(name:string):void;importESModule(uri:string):unknown};
 Cc:Record<string,{getService(iid:unknown):CstCipher}>;Ci:{nsISecretDecoderRing:unknown};
 XMLHttpRequest:new()=>Request;
 IOUtils:{read(path:string,options?:{maxBytes:number}):Promise<Uint8Array>;write(path:string,data:Uint8Array):Promise<unknown>;remove(path:string,options?:unknown):Promise<unknown>};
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
interface Page {url:string;title:string;doi:string;pdfUrls:string[];visibleIopPdf?:boolean;challenge:boolean;passwordForm:boolean;trustedIdp:boolean;authenticated?:boolean}
interface ViewerChrome {
 minimize?():void;
 restore?():void;
 windowState?:number;
 STATE_MINIMIZED?:number;
 Services?:{io:{newURI(url:string):unknown}};
 loadURI?(uri:unknown,options:{allowJavaScript:boolean}):void;
}
function setViewerVisible(viewer:Viewer,visible:boolean):void {
 const chrome=viewer as Viewer&ViewerChrome;
 if(viewer.closed)return;
 try{
  if(visible){if(chrome.windowState===chrome.STATE_MINIMIZED)chrome.restore?.()}
  else if(chrome.windowState!==chrome.STATE_MINIMIZED)chrome.minimize?.();
 }catch{}
}
const ACTOR='PaperEnricherCst';
const nativeHost=(z:RuntimeZotero)=>z.getMainWindow?.() as unknown as NativeHost;
export function cstNativeCipher(z:RuntimeZotero):CstCipher|null {
 try{const host=nativeHost(z);return host.Cc['@mozilla.org/security/sdr;1']!.getService(host.Ci.nsISecretDecoderRing)}catch{return null}
}
/** basicViewer normally replaces its title on navigation; restore the task identity after that handler. */
const viewerTitles=new WeakMap<Viewer,{browser:Browser|null;title:string}>();
export function bindCstViewerTitle(viewer:Viewer,number:number,label:string,stage:'打开 DOI'|'下载 PDF'='打开 DOI'):void{
 let state=viewerTitles.get(viewer);if(!state){state={browser:null,title:''};viewerTitles.set(viewer,state)}state.title=`${number}. ${label} — ${stage}`;
 const current=state,apply=()=>{if(!viewer.closed)viewer.document.title=current.title};
 apply();const browser=viewer.browser??viewer.document.querySelector('browser');if(browser&&state.browser!==browser){state.browser=browser;browser.addEventListener?.('pagetitlechanged',apply)}
}
const abortCheck=(signal:AbortSignal)=>{if(signal.aborted)throw Error('已停止')};
export function cstActorRequest(actor:Actor|undefined,name:string,data:unknown,signal:AbortSignal):Promise<unknown>{
 abortCheck(signal);if(!actor)return Promise.resolve(null);
 return new Promise((resolve,reject)=>{let done=false;const finish=(value:unknown,error?:Error)=>{if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);if(error)reject(error);else resolve(value)};const cancel=()=>finish(null,Error('已停止'));const timer=setTimeout(()=>finish(null),3000);signal.addEventListener('abort',cancel,{once:true});if(signal.aborted){cancel();return}actor.sendQuery(name,data).then(v=>finish(v),()=>finish(null));});
}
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

export async function findNativePdf(z:RuntimeZotero,item:RuntimeItem,signal:AbortSignal):Promise<boolean>{
 const attachments=z.Attachments as (RuntimeZotero['Attachments']&{
  downloadFirstAvailableFile?(resolvers:unknown[],path:string,options:unknown):Promise<{url?:string}|false>;
 });
 if(!attachments?.getFileResolvers||!attachments.downloadFirstAvailableFile)return false;
 abortCheck(signal);
 if(await primaryLocalPdf(z,item))return false;
 const resolvers=[...await attachments.getFileResolvers(item)];
 const mdpi=mdpiFileResolver(z,item.getField('DOI'),signal);if(mdpi)resolvers.unshift(mdpi);
 if(!resolvers.length)return false;
 const retry=frontiersRetryHooks(signal);
 const host=nativeHost(z),native=z as NativeZotero,doi=normalizeDoi(item.getField('DOI'));
 const path=host.PathUtils.join(native.getTempDirectory().path,`paper-enricher-native-${item.id}-${Date.now()}.pdf`);
 try{
  abortCheck(signal);
  const result=await attachments.downloadFirstAvailableFile(resolvers,path,{
   enforceFileType:true,shouldDisplayCaptcha:false,...retry,
  });
  abortCheck(signal);if(!result||!result.url)return false;
  const header=await host.IOUtils.read(path,{maxBytes:5});
  if(header.length!==5||![37,80,68,70,45].every((byte,i)=>header[i]===byte))return false;
  await (item as RuntimeItem&{loadDataType?(type:string):Promise<void>}).loadDataType?.('childItems');
  if(item.deleted||normalizeDoi(item.getField('DOI'))!==doi||await primaryLocalPdf(z,item))return false;
  await cstImportWithoutIndex(z,item,path,signal);return true;
 }finally{await host.IOUtils.remove(path,{ignoreAbsent:true}).catch(()=>{})}
}

export async function pickLocalPdf(z:RuntimeZotero,item:RuntimeItem,signal:AbortSignal):Promise<boolean>{
 abortCheck(signal);
 const doi=normalizeDoi(item.getField('DOI'));
 const window=z.getMainWindow?.() as unknown as {
  browsingContext:unknown;
  Cc:Record<string,{createInstance(iid:unknown):{init(context:unknown,title:string,mode:number):void;appendFilter(label:string,pattern:string):void;open(callback:(value:number)=>void):void;file?:{path:string}}}>;
  Ci:{nsIFilePicker:{modeOpen:number;returnOK:number}};
 }|undefined;
 if(!window?.browsingContext)throw Error('无法打开 PDF 文件选择器');
 const api=window.Ci.nsIFilePicker,picker=window.Cc['@mozilla.org/filepicker;1']!.createInstance(api);
 picker.init(window.browsingContext,'选择这篇论文的 PDF',api.modeOpen);
 picker.appendFilter('PDF','*.pdf');
 const path=await new Promise<string|null>(resolve=>picker.open(value=>resolve(value===api.returnOK?picker.file?.path??null:null)));
 abortCheck(signal);if(!path)return false;
 const header=await nativeHost(z).IOUtils.read(path,{maxBytes:5});
 if(header.length!==5||![37,80,68,70,45].every((byte,i)=>header[i]===byte))throw Error('选择的文件不是有效 PDF');
 if(item.deleted||normalizeDoi(item.getField('DOI'))!==doi)throw Error('原条目已变更，请重新选择 PDF');
 await (item as RuntimeItem&{loadDataType?(type:string):Promise<void>}).loadDataType?.('childItems');
 if(await primaryLocalPdf(z,item))return false;
 await cstImportWithoutIndex(z,item,path,signal);
 return true;
}

export function createCstNativeGateway(z:RuntimeZotero,vault:ReturnType<typeof createCstVault>):CstGateway{
 let context:{id:number;dispose():void}|null=null,viewer:Viewer|null=null,registered=false,current:ItemRef|null=null,publisher:CstPublisher|null=null,disposed=false;
 const host=()=>nativeHost(z),native=z as NativeZotero;
 let viewerStage:'打开 DOI'|'下载 PDF'='打开 DOI';
 const init=()=>{if(disposed)throw Error('已停止');if(!registered){host().ChromeUtils.registerWindowActor(ACTOR,{child:{esModuleURI:'chrome://paper-enricher/content/cst-access-child.mjs?v=136.1'},allFrames:false,matches:['https://*/*']});registered=true}context??=native.HTTP.newCookieContext()};
 const actor=()=>{const b=viewer?.browser??viewer?.document.querySelector('browser');return b?.browsingContext?.currentWindowGlobal?.getActor(ACTOR)};
 const query=async(name:string,data:unknown,signal:AbortSignal)=>{try{return await cstActorRequest(actor(),name,data,signal)}catch{abortCheck(signal);return null}};
 const inspect=async(signal:AbortSignal):Promise<Page|null>=>await query('inspect',{pdfSelectors:publisher?.pdfSelectors??[]},signal) as Page|null;
 const open=async(doi:string,signal:AbortSignal)=>{
  init();
  if(viewer&&!viewer.closed){viewer.close();viewer=null;await delay(signal,150)}
  abortCheck(signal);
  viewer=native.openInViewer('https://doi.org/'+doi,{allowJavaScript:true,userContextId:context!.id});
  setViewerVisible(viewer,false);
 };
 const clickDownload=async(pdf:string,signal:AbortSignal):Promise<Uint8Array|null>=>{
  const h=host(),browser=viewer?.browser??viewer?.document.querySelector('browser');if(!browser||!publisher)return null;
  const {nsUnknownContentTypeDialog}=h.ChromeUtils.importESModule('resource://gre/modules/HelperAppDlg.sys.mjs') as {nsUnknownContentTypeDialog:{prototype:CstClickCapture['picker']}};
  const {Downloads}=h.ChromeUtils.importESModule('resource://gre/modules/Downloads.sys.mjs') as {Downloads:{ALL:unknown;getList(kind:unknown):Promise<CstClickCapture['list']>}};
  const path=h.PathUtils.join(native.getTempDirectory().path,`paper-enricher-click-${Date.now()}.pdf`),file=z.File?.pathToFile?.(path);if(!file)return null;
  const expected=new URL(pdf),allowed=publisher;
  let needsHuman=false;
  return captureCstClickDownload({picker:nsUnknownContentTypeDialog.prototype,targetFile:file,targetPath:path,list:await Downloads.getList(Downloads.ALL),
   matchesSource:url=>{try{const u=new URL(url);return publisherUrlAllowed(url,allowed)&&u.origin===expected.origin&&u.pathname===expected.pathname&&(allowed.id==='iop'||u.search===expected.search)}catch{return false}},
   ...(allowed.id==='iop'?{waitForSavePromptMs:60000}:{}),
   onSavePrompt:elapsedMs=>z.debug?.(`[paper-enricher] CSTCloud: 页面下载收到保存请求，耗时 ${elapsedMs} ms`),
   needsHumanVerification:async()=>{needsHuman=Boolean((await inspect(signal))?.challenge);return needsHuman},
   click:async()=>{
    const chrome=viewer as ViewerChrome|null;
    if(allowed.id==='iop'&&chrome?.loadURI&&chrome.Services){
     chrome.loadURI(chrome.Services.io.newURI(pdf),{allowJavaScript:true});return true;
    }
    const result=await query('clickPdf',{url:pdf,allowedHosts:allowed.hosts},signal) as {status?:string}|null;return result?.status==='clicked';
   },
   stopNavigation:()=>{if(needsHuman)return;void actor()?.sendQuery('cancelPdfClick').catch(()=>{});browser.stop?.()},
   read:path=>h.IOUtils.read(path),remove:path=>h.IOUtils.remove(path,{ignoreAbsent:true})},signal);
 };
 return{
  async peekAuthentication(signal){
   if(!viewer||viewer.closed)return null;
   const page=await inspect(signal);
   return page?.authenticated?'机构认证通过':page?.challenge?'需完成验证码':page?.passwordForm?'待完成机构登录':null;
  },
  async providerForItem(ref){const item=await z.Items?.getByLibraryAndKeyAsync(ref.libraryId,ref.itemKey);return item?cstPublisher(normalizeDoi(item.getField('DOI'))??'')?.label??'':''},
  async attempt(ref,signal,_confirmed,position,authenticationRedirected=false):Promise<CstAttempt>{
   const item=await z.Items?.getByLibraryAndKeyAsync(ref.libraryId,ref.itemKey);abortCheck(signal);
   const label=item?item.getField('title'):ref.itemKey;
   const result=(status:CstAttempt['status'],message:string,humanVerification=false):CstAttempt=>({status:status==='paused'&&!humanVerification?'failed':status,label,provider:publisher?.label??'',message});
   if(!item||item.deleted||item.itemType!=='journalArticle')return result('skipped','不支持非期刊论文');
   await (item as RuntimeItem&{loadDataType?(type:string):Promise<void>}).loadDataType?.('childItems');
   if(await primaryLocalPdf(z,item))return result('existing','已有本地 PDF');
   if(automaticPdfDisabled(item.getField('DOI')))return{status:'skipped',label,provider:cstPublisher(normalizeDoi(item.getField('DOI'))??'')?.label??'',message:AUTOMATIC_PDF_DISABLED_MESSAGE};
   const doi=normalizeDoi(item.getField('DOI'));publisher=doi?cstPublisher(doi):null;
   if(!doi||!publisher)return result('failed',doi?'尚无此出版社的 CST 适配入口':'缺少有效 DOI');
   const same=current?.libraryId===ref.libraryId&&current.itemKey===ref.itemKey;
   if(!same||!viewer||viewer.closed){current={...ref};viewerStage='打开 DOI';await open(doi,signal)}
   else setViewerVisible(viewer,false);
   let page:Page|null=null,sawIdp=false,loginSubmittedAt=0,reopenedExpiredSession=false;
   for(let step=0;step<40;step++){
    if(viewer){setViewerVisible(viewer,false);bindCstViewerTitle(viewer,position?.number??1,label,viewerStage)}
    abortCheck(signal);page=await inspect(signal);
    if(page?.challenge)return result('paused','请在弹窗完成验证码后点击继续；反复验证可跳过此出版商',true);
    if(page?.trustedIdp){
     if(/uncaught exception|expired|会话.*(?:失效|过期)/i.test(page.title)){
      if(reopenedExpiredSession)return result('paused','机构认证会话仍然异常，请检查认证页面');
      reopenedExpiredSession=true;loginSubmittedAt=0;sawIdp=false;
      z.debug?.('[paper-enricher] CSTCloud: 重新发起过期认证');
      await open(doi,signal);await delay(signal,750);continue;
     }
     sawIdp=true;let secret=null;try{secret=vault.read()}catch{}
     if(!page.passwordForm){await delay(signal,500);continue;}
     if(secret?.autoLogin&&!loginSubmittedAt){
      const filled=await query('fillCst',{account:secret.account,password:secret.password},signal) as {status:string}|null;
      if(filled?.status==='submitted'){loginSubmittedAt=Date.now();z.debug?.('[paper-enricher] CSTCloud: 已向官方登录页提交凭据')}
      else if(step>5)return result('paused','请在弹窗完成机构登录；当前登录表单尚未就绪');
     }else if(!loginSubmittedAt||Date.now()-loginSubmittedAt>6000)return result('paused','请完成 CSTCloud 机构登录或二次认证，再继续');
    }else if(page&&(publisher.id==='optica'||publisher.id==='iop')&&new URL(page.url).origin==='https://wayfinder.openathens.net'){
     // This broker is trusted for institution selection only, never for PDF downloads or credentials.
     const route=await query('chooseCst',{allowedHosts:['wayfinder.openathens.net']},signal) as {status:string}|null;
     if(route?.status==='selected')z.debug?.('[paper-enricher] CSTCloud: 已选择 OpenAthens 机构');
     if((!route||route.status==='not_found'||route.status==='waiting')&&step>25)return result('paused',`${publisher.label} 机构选择页未找到 CSTCloud，请核对机构选项`);
    }else if(page&&publisherUrlAllowed(page.url,publisher)){
     if(page.pdfUrls.length&&(publisher.id!=='iop'||page.visibleIopPdf))break;
     if(!sawIdp){
      const route=await query('chooseCst',{allowedHosts:publisher.hosts},signal) as {status:string}|undefined;
      if((!route||route.status==='not_found')&&step>(new URL(page.url).hostname==='wayf.springernature.com'?25:5))return result('paused','请在弹窗完成 CSTCloud 机构认证后点击继续');
     }else if(step>2)return result('paused','尚未找到 PDF 下载入口，请确认机构权限或在窗口中打开论文详情页');
    }
    await delay(signal,750);
   }
   abortCheck(signal);
   if(!page||!publisherUrlAllowed(page.url,publisher))return result('paused','认证尚未完成，请在窗口检查 CSTCloud 入口');
   const pageDoi=normalizeDoi(page.doi);
   if(!pageDoi&&(/(^|\.)(?:wayf|idp)\./i.test(new URL(page.url).hostname)||/\/(?:saml|sso|auth|login)(?:\/|$)/i.test(new URL(page.url).pathname)))return result('paused','机构认证尚未完成，请在当前弹窗继续');
   if(pageDoi!==doi)return result('paused',pageDoi?'页面 DOI 与原条目不同，未下载':'页面未提供可核对 DOI，需人工确认原文入口');
   if(publisher.id==='iop'&&!page.visibleIopPdf)return result('paused','IOP 论文页未显示 PDF 按钮，请检查机构认证入口');
   const pdf=page.pdfUrls.find(url=>publisherUrlAllowed(url,publisher!)&&!signedPdfExpired(url));
   if(!pdf)return result('paused','没有可用 PDF 链接，请重新打开该论文下载入口后继续');
   viewerStage='下载 PDF';
   if(viewer)bindCstViewerTitle(viewer,position?.number??1,label,viewerStage);
   const response=await cstBinaryRequest(host(),pdf,context!.id,signal);abortCheck(signal);
   const authenticate=async(message:string):Promise<CstAttempt>=>{const oldUrl=page!.url;const route=await query('chooseCst',{allowedHosts:publisher!.hosts},signal) as {status:string}|null;if(!authenticationRedirected&&route&&['opened','selected'].includes(route.status)){for(let n=0;n<12;n++){await delay(signal,300);const arrived=await inspect(signal);if(arrived&&arrived.url!==oldUrl)break}return this.attempt(ref,signal,true,position,true)}return result('paused',message)};
   if(response.status===403||response.status===429||response.status===401)return authenticate(`PDF 返回 ${response.status}，请完成机构认证或跳过此出版商`);
   let bytes=response.bytes;
   if(response.status<200||response.status>=300||!publisherUrlAllowed(response.url,publisher)||bytes.length<5||[37,80,68,70,45].some((v,i)=>bytes[i]!==v)){
    // Springer can serve HTML to background requests while an ordinary authenticated click downloads the PDF.
    const captured=['springer','iop'].includes(publisher.id)?await clickDownload(pdf,signal):null;abortCheck(signal);
    if(!captured){
     if((await inspect(signal))?.challenge)return result('paused','PDF 下载需要人机验证，请完成后点击继续',true);
     return authenticate('后台未取得 PDF');
    }
    bytes=captured;
   }
   // Recheck after the network request, including edits performed in another window.
   await (item as RuntimeItem&{loadDataType?(type:string):Promise<void>}).loadDataType?.('childItems');
   if(await primaryLocalPdf(z,item))return result('existing','已由其他操作添加 PDF');
   if(item.deleted||normalizeDoi(item.getField('DOI'))!==doi)return result('paused','条目标识已变更，未写入附件');
   const temp=host().PathUtils.join(native.getTempDirectory().path,`paper-enricher-cst-${item.id}-${Date.now()}.pdf`);
   try{await host().IOUtils.write(temp,bytes);abortCheck(signal);await cstImportWithoutIndex(z,item,temp,signal)}
   finally{await host().IOUtils.remove(temp,{ignoreAbsent:true}).catch(()=>{})}
   return result('saved','PDF 已保存到原条目下');
  },
  openVerification(){if(!viewer||viewer.closed)throw Error('请先开始查找选中文献或收藏夹全文');setViewerVisible(viewer,true);viewer.focus()},
  async waitForVerification(signal){
   abortCheck(signal);const win=viewer,doc=win?.document;if(!win||win.closed||!doc?.createXULElement||!doc.documentElement)return false;
   return new Promise<boolean>((resolve,reject)=>{
    const bar=doc.createXULElement!('hbox'),next=doc.createXULElement!('button'),skip=doc.createXULElement!('button');next.setAttribute('label','继续');skip.setAttribute('label','跳过此出版商');bar.appendChild(next);bar.appendChild(skip);
    const ref=current;
    if(ref&&z.launchURL){
     const external=doc.createXULElement!('button');external.setAttribute('label','在浏览器中打开');
     external.addEventListener('command',()=>{void (async()=>{
      const item=await z.Items?.getByLibraryAndKeyAsync(ref.libraryId,ref.itemKey);
      const doi=item&&!item.deleted?normalizeDoi(item.getField('DOI')):null;
      if(doi&&!signal.aborted&&!win.closed)z.launchURL?.('https://doi.org/'+doi);
     })().catch(()=>{})});
     bar.appendChild(external);
    }
    doc.documentElement!.appendChild(bar);
    let done=false;const finish=(value:boolean,aborted=false)=>{if(done)return;done=true;bar.remove();signal.removeEventListener('abort',cancel);win.removeEventListener?.('unload',closed);if(aborted)reject(Error('已停止'));else resolve(value)};
    const cancel=()=>finish(false,true),closed=()=>finish(false);next.addEventListener('command',()=>finish(true));skip.addEventListener('command',()=>finish(false));signal.addEventListener('abort',cancel,{once:true});win.addEventListener?.('unload',closed);if(signal.aborted)cancel();
   });
  },
  async testAuthentication(signal,background=false){
   init();const saved=vault.read();
   const existing=await inspect(signal);if(!background&&existing?.authenticated)return'机构认证通过';
   if(!saved)return'未保存账号密码';
   if(background&&existing?.challenge)return'需完成验证码';
   let page=await inspect(signal);if(background||!page?.trustedIdp){viewer?.close();current=null;publisher=null;viewer=native.openInViewer('https://passport.escience.cn/',{allowJavaScript:true,userContextId:context!.id})}
   if(background&&viewer)setViewerVisible(viewer,false);
   let submitted=false,opened=false;
   for(let step=0;step<25;step++){await delay(signal,700);page=await inspect(signal);if(page?.challenge){if(!background)viewer?.focus();return'需完成验证码'}if(page?.authenticated)return'机构认证通过';if(page?.trustedIdp&&/uncaught exception/i.test(page.title))return'机构认证服务异常';if(page?.trustedIdp&&page.passwordForm&&!submitted){if(background&&!saved.autoLogin)return'待完成机构登录';const filled=await query('fillCst',{account:saved.account,password:saved.password},signal) as {status:string}|null;submitted=filled?.status==='submitted';}else if(page?.trustedIdp&&!page.passwordForm&&!opened){const route=await query('openCstLogin',{},signal) as {status:string}|null;opened=route?.status==='opened';}}
   if(!background)viewer?.focus();return'待完成机构登录';
  },
  dispose(){disposed=true;viewer?.close();context?.dispose();context=null;if(registered){host().ChromeUtils.unregisterWindowActor(ACTOR);registered=false}},
 };
}
