import type {ItemRef} from '../../contracts/identity.js';
import type {RuntimeItem,RuntimeZotero} from '../runtime.js';
import {normalizeDoi} from '../../modules/storage/index.js';
import {readJsonPref,writeJsonPref,type PrefAccess} from './prefs.js';
import {primaryLocalPdf} from './primary-pdf.js';
import {cstImportWithoutIndex} from './cst-native.js';

interface Target {item:ItemRef;doi:string;title:string;openedAt:number;number?:number}
export interface ConnectorPdfEvent {item:ItemRef;message:string}
interface Audit extends ConnectorPdfEvent {at:string;action:string;doi:string;attachmentKey?:string}
interface Payload {id?:string|number;DOI?:string;title?:string;url?:string;uri?:string;sessionID?:string;parentItemID?:string;items?:Payload[];attachments?:Payload[]}
interface Request {data:unknown;headers:Record<string,string>;searchParams?:{get(key:string):string|null}}
type Response=number|[number,string,string?];
type Handler=(this:unknown,request:Request)=>Promise<Response>;
interface Session {getItemByConnectorKey(key:string):RuntimeItem|undefined;_items:Record<string,RuntimeItem>;update(...args:unknown[]):Promise<void>}
interface Server {Endpoints:Record<string,{prototype:{init:Handler}}>;Connector:{SessionManager:{get(id:string):Session|undefined;create(id:string,action:string,request:Request):Session}}}
interface Host {IOUtils:{read(path:string,options:{maxBytes:number}):Promise<Uint8Array>;write(path:string,bytes:Uint8Array):Promise<unknown>;remove(path:string,options:unknown):Promise<unknown>;makeDirectory(path:string,options:unknown):Promise<unknown>};PathUtils:{join(...parts:string[]):string};Services?:{prompt:{confirm(window:unknown,title:string,message:string):boolean}}}
interface Native {Server?:Server;getTempDirectory():{path:string};File:{putNetworkStream(path:string,stream:unknown,bytes:number):Promise<void>};debug?(message:string):void}
const TARGETS='fulltext.connector.targets',HISTORY='fulltext.connector.history',TTL=2*60*60*1000;
const key=(ref:ItemRef)=>`${ref.libraryId}/${ref.itemKey}`;
const titleKey=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
function doiFromUrl(value:string|undefined):string|null {
 if(!value)return null;
 try{const url=new URL(value);const match=decodeURIComponent(url.pathname).match(/10\.\d{4,9}\/[^\s]+/i);return match?normalizeDoi(match[0]):null}catch{return null}
}
const header=(request:Request,name:string)=>Object.entries(request.headers??{}).find(([key])=>key.toLowerCase()===name.toLowerCase())?.[1]??'';
const json=(status:number,value:unknown):Response=>[status,'application/json',JSON.stringify(value)];

/** Only explicit browser handoffs may reuse a parent. Ordinary Connector saves keep their native path. */
export function createConnectorHandoff(z:RuntimeZotero,prefs:PrefAccess){
 const native=z as RuntimeZotero&Native,host=()=>z.getMainWindow?.() as unknown as Host;
 const listeners=new Set<(event:ConnectorPdfEvent)=>void>(),sessions=new Map<string,{target:Target;parentKey:string}>();
 const targets=new Map<string,Target>();
 for(const target of readJsonPref<Target[]>(prefs,TARGETS,[]))if(target?.item&&typeof target.openedAt==='number'&&Date.now()-target.openedAt<TTL)targets.set(key(target.item),target);
 let enabled=false,disposed=false,serial=Promise.resolve<unknown>(undefined),counter=0;
 const abort=new AbortController(),restores:Array<()=>void>=[];
 const persist=()=>writeJsonPref(prefs,TARGETS,[...targets.values()].slice(-20));
 const recent=()=>{for(const [id,target] of targets)if(Date.now()-target.openedAt>TTL)targets.delete(id);return [...targets.values()]};
 async function audit(target:Target,action:string,message:string,attachmentKey?:string){
  const event:Audit={at:new Date().toISOString(),action,item:target.item,doi:target.doi,message,...(attachmentKey?{attachmentKey}:{})};
  const rows=[...readJsonPref<Audit[]>(prefs,HISTORY,[]),event].slice(-100);writeJsonPref(prefs,HISTORY,rows);
  native.debug?.('[paper-enricher] Connector '+JSON.stringify(event));
  try{if(z.DataDirectory?.dir){const directory=host().PathUtils.join(z.DataDirectory.dir,'paper-enricher');await host().IOUtils.makeDirectory(directory,{ignoreExisting:true});await host().IOUtils.write(host().PathUtils.join(directory,'connector-handoff-log.json'),new TextEncoder().encode(JSON.stringify(rows,null,2)))}}catch{z.logError?.('Connector 操作记录文件写入失败，记录已保留在插件设置中')}
 }
 async function parent(target:Target){
  const item=await z.Items?.getByLibraryAndKeyAsync(target.item.libraryId,target.item.itemKey);
  if(!item||item.deleted||item.itemType!=='journalArticle'||normalizeDoi(item.getField('DOI'))!==target.doi)throw Error('原期刊条目或 DOI 已变更，未写入 PDF');
  const library=z.Libraries?.get(item.libraryID) as {editable?:boolean;filesEditable?:boolean}|undefined;
  if(library?.editable===false||library?.filesEditable===false)throw Error('原条目所在文库不可写入附件');
  await (item as RuntimeItem&{loadDataType?(type:string):Promise<void>}).loadDataType?.('childItems');return item;
 }
 function match(data:Payload):Target|null{
  const doi=normalizeDoi(data.DOI??'')??doiFromUrl(data.url??data.uri);
  const matches=recent().filter(target=>doi?target.doi===doi:!!data.title&&titleKey(target.title)===titleKey(data.title));
  if(matches.length>1)throw Error('多个原条目具有相同标识，请从目标条目的全文格重新打开');
  return matches[0]??null;
 }
 function metadata(request:Request):Payload|null{try{return JSON.parse(header(request,'X-Metadata')) as Payload}catch{return null}}
 const sessionId=(request:Request,data:Payload)=>data.sessionID??request.searchParams?.get('sessionID')??'';
 function bindSession(id:string,target:Target,parentKey:string,item:RuntimeItem,request:Request,action:string){
  if(!id||!parentKey)throw Error('Connector 保存会话缺少标识');
  const manager=native.Server!.Connector.SessionManager;
  if(sessions.has(id)){const old=sessions.get(id)!;if(key(old.target.item)!==key(target.item)||old.parentKey!==parentKey)throw Error('Connector 会话目标冲突');return}
  if(manager.get(id))throw Error('Connector 已存在其他保存会话');
  const session=manager.create(id,action,request);
  // Do not call addItem/update: those replace the original item's tags and collections.
  session._items={[parentKey]:item};session.update=async()=>{};
  sessions.set(id,{target,parentKey});
 }
 async function receive(request:Request,target:Target){
  const length=Number(header(request,'Content-Length')),mime=header(request,'Content-Type').split(';')[0]!.trim().toLowerCase();
  if(!['application/pdf','application/octet-stream'].includes(mime)||!Number.isSafeInteger(length)||length<5||length>100*1024*1024)throw Error('Connector 未提供有效 PDF 文件');
  let item=await parent(target);const existing=await primaryLocalPdf(z,item);
  if(existing){await audit(target,'already_present','原条目已有 PDF，跳过重复保存',existing.key);return existing}
  const path=host().PathUtils.join(native.getTempDirectory().path,`paper-enricher-connector-${Date.now()}-${++counter}.pdf`);
  try{
   if(abort.signal.aborted)throw Error('插件已停止');
   await native.File.putNetworkStream(path,request.data,length);
   const bytes=await host().IOUtils.read(path,{maxBytes:5});
   if(bytes.length!==5||![37,80,68,70,45].every((value,index)=>bytes[index]===value))throw Error('Connector 传来的内容不是 PDF');
   item=await parent(target);const duplicate=await primaryLocalPdf(z,item);
   if(duplicate){await audit(target,'already_present','原条目已有 PDF，跳过重复保存',duplicate.key);return duplicate}
   const pdf=await cstImportWithoutIndex(z,item,path,abort.signal);
   await audit(target,'pdf_saved','Connector PDF 已保存到原条目',pdf.key);
   for(const listener of listeners)try{listener({item:target.item,message:'Connector PDF 已保存到原条目'})}catch{}
   return pdf;
  }finally{await host().IOUtils.remove(path,{ignoreAbsent:true}).catch(()=>{})}
 }
 function hook(name:string,handler:(request:Request,original:()=>Promise<Response>)=>Promise<Response>){
  const prototype=native.Server?.Endpoints['/connector/'+name]?.prototype;if(!prototype)return;
  const original=prototype.init;
  const wrapped:Handler=function(request){const invoke=()=>handler(request,()=>original.call(this,request));const task=serial.then(invoke);serial=task.catch(()=>{});return task};
  prototype.init=wrapped;restores.push(()=>{if(prototype.init===wrapped)prototype.init=original});
 }
 const protect=(handler:(request:Request,original:()=>Promise<Response>)=>Promise<Response>)=>async(request:Request,original:()=>Promise<Response>)=>{
  try{return await handler(request,original)}catch(error){const message=error instanceof Error?error.message:'Connector 保存失败';return json(409,{error:'PAPER_ENRICHER_HANDOFF',message})}
 };
 return {
  bind(){
   if(enabled||disposed)return enabled;
   const server=native.Server;
   if(!server?.Connector?.SessionManager||!['saveItems','saveAttachment','saveStandaloneAttachment'].every(name=>server.Endpoints['/connector/'+name]?.prototype?.init))return false;
   hook('saveItems',protect(async(request,original)=>{
    const data=request.data as Payload;if(data.items?.length!==1)return original();
    const candidate=data.items[0]!,target=match(candidate);if(!target)return original();
    const item=await parent(target);bindSession(data.sessionID??'',target,String(candidate.id??''),item,request,'saveItems');
    await audit(target,'session_bound','Connector 保存会话已绑定原条目');return[201,'application/json'];
   }));
   hook('saveSnapshot',protect(async(request,original)=>{
    const data=request.data as Payload,target=match(data);if(!target)return original();
    bindSession(data.sessionID??'',target,data.url??data.uri??'',await parent(target),request,'saveSnapshot');
    await audit(target,'session_bound','Connector 页面会话已绑定原条目，等待 PDF');return[201,'application/json'];
   }));
   hook('saveAttachment',protect(async(request,original)=>{
    const data=metadata(request);if(!data)return original();const binding=sessions.get(sessionId(request,data));if(!binding)return original();
    if(String(data.parentItemID)!==binding.parentKey)throw Error('Connector 附件的父条目标识不符');
    try{await receive(request,binding.target);return 201}catch(error){await audit(binding.target,'save_failed','Connector PDF 保存失败');throw error}
   }));
   hook('saveStandaloneAttachment',protect(async(request,original)=>{
    const data=metadata(request);if(!data)return original();let target=match(data);
    if(!target){
     if(data.DOI||doiFromUrl(data.url))return original();
     const active=recent();if(!active.length)return original();
     if(active.length!==1)throw Error('存在多个待接收条目，请从目标条目的全文格重新打开 DOI 后保存');
     target=active[0]!;
     const accepted=host().Services?.prompt.confirm(z.getMainWindow?.(),'确认 PDF 归属',`将当前浏览器 PDF 附加到${target.number?` ${target.number} 号`:'此'}文献？\n\n${target.title}\n\nDOI ${target.doi}\n\n无法从浏览器文件信息自动核对 DOI，请确认这就是该论文的 PDF。`);
     if(!accepted){await audit(target,'cancelled','用户取消无法核对 DOI 的 PDF 关联');return json(409,{error:'HANDOFF_NOT_CONFIRMED'})}
    }
    const id=sessionId(request,data);bindSession(id,target,data.url??'',await parent(target),request,'saveStandaloneAttachment');
    try{await receive(request,target);return json(201,{canRecognize:false})}catch(error){await audit(target,'save_failed','Connector PDF 保存失败');throw error}
   }));
   hook('saveSingleFile',async(request,original)=>sessions.has((request.data as Payload).sessionID??'')?[200,'application/json']:original());
   hook('hasAttachmentResolvers',async(request,original)=>sessions.has((request.data as Payload).sessionID??'')?json(200,false):original());
   hook('saveAttachmentFromResolver',async(request,original)=>sessions.has((request.data as Payload).sessionID??'')?json(409,{error:'USE_BROWSER_PDF'}):original());
   enabled=true;return true;
  },
  async prepare(item:ItemRef,position?:{number:number}){
   if(!enabled||disposed)throw Error('Connector 联动尚未就绪');
   const original=await z.Items?.getByLibraryAndKeyAsync(item.libraryId,item.itemKey),doi=normalizeDoi(original?original.getField('DOI'):'');
   if(!doi)throw Error('原条目没有有效 DOI');
   const target:Target={item,doi,title:original?original.getField('title'):'',openedAt:Date.now(),number:position?.number};
   await parent(target);recent();for(const [id,old] of targets)if(old.doi===doi)targets.delete(id);
   targets.set(key(item),target);persist();await audit(target,'browser_handoff','已准备接收浏览器 Connector 保存的 PDF');
  },
  subscribe(listener:(event:ConnectorPdfEvent)=>void){listeners.add(listener);return()=>{listeners.delete(listener)}},
  history:()=>readJsonPref<Audit[]>(prefs,HISTORY,[]),
  dispose(){disposed=true;abort.abort();for(const restore of restores.reverse())restore();listeners.clear();sessions.clear();enabled=false;},
 };
}
export type ConnectorHandoff=ReturnType<typeof createConnectorHandoff>;
