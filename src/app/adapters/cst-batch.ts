import type {ItemRef,CollectionRef} from '../../contracts/identity.js';
import type {CstAccess,CstProgress} from '../../ui/cst-access.js';
import {readJsonPref,writeJsonPref,type PrefAccess} from './prefs.js';
import {createCstVault} from './cst-vault.js';

export interface CstAttempt {status:'saved'|'existing'|'skipped'|'paused'|'failed';label:string;provider:string;message:string}
export interface CstGateway {
 attempt(item:ItemRef,signal:AbortSignal,confirmed:boolean,position?:{number:number;total:number},authenticationRedirected?:boolean):Promise<CstAttempt>;
 openVerification():void; dispose():void;
 waitForVerification?(signal:AbortSignal):Promise<boolean>;
 testAuthentication?(signal:AbortSignal,background?:boolean):Promise<string>;
 peekAuthentication?(signal:AbortSignal):Promise<string|null>;
 providerForItem?(item:ItemRef):Promise<string>;
}
const KEY='fulltext.cstcloud.queue';
interface Checkpoint {items:ItemRef[];index:number;saved:number;existing:number;failed:number}
/** Checkpoints contain identifiers and counters only; never auth tokens or signed URLs. */
export function createCstBatch(options:{prefs:PrefAccess;gateway:CstGateway;vault:ReturnType<typeof createCstVault>;selected():ItemRef[];currentCollection():CollectionRef|null;list(collection:CollectionRef):Promise<ItemRef[]>}):CstAccess{
 const {prefs,gateway,vault}=options;
 const raw=readJsonPref<Checkpoint|null>(prefs,KEY,null);
 let job:Checkpoint|null=raw&&Array.isArray(raw.items)&&Number.isInteger(raw.index)&&raw.index>=0&&raw.index<=raw.items.length?raw:null;
 let state:CstProgress={phase:job&&job.index<job.items.length?'stopped':'idle',total:job?.items.length??0,completed:job?.index??0,saved:job?.saved??0,existing:job?.existing??0,failed:job?.failed??0,pending:job?job.items.length-job.index:0,currentLabel:'',provider:'',message:job?'可继续上次任务':''};
 const listeners=new Set<(state:CstProgress)=>void>();let controller:AbortController|null=null,active=false,disposed=false,epoch=0;
 let fieldJob='',fieldSignal:AbortSignal|null=null;const skippedProviders=new Set<string>();
 let testing=false;
 let auth={verified:false,checkedAt:null as number|null,message:'未测试'};
 const remember=(message:string)=>{auth={verified:message==='机构认证通过',checkedAt:Date.now(),message};emit({});return message};
 let backgroundBusy=false,backgroundAbort:AbortController|null=null,backgroundTask:Promise<void>|null=null;
 let needsHuman=false,authRevision=0;
 const background=async()=>{
  const config=readJsonPref<{provider?:string}>(prefs,'fulltext.institution',{});
  const credentials=vault.status();
  if(disposed||active||backgroundBusy||state.phase==='paused'||config.provider!=='cstcloud'||!credentials.saved||!credentials.autoLogin||!gateway.testAuthentication)return;
  backgroundBusy=true;backgroundAbort=new AbortController();const revision=authRevision;
  try{
   const message=needsHuman?await gateway.peekAuthentication?.(backgroundAbort.signal):await gateway.testAuthentication(backgroundAbort.signal,true);
   if(message&&revision===authRevision&&!backgroundAbort.signal.aborted){remember(message);needsHuman=message!=='机构认证通过'}
  }catch{if(!backgroundAbort.signal.aborted)remember('后台认证检查失败')}
  finally{backgroundBusy=false;backgroundAbort=null}
 };
 const monitor=setInterval(()=>{if(!backgroundTask)backgroundTask=background().finally(()=>{backgroundTask=null})},60000);
 (monitor as unknown as {unref?:()=>void}).unref?.();
 const emit=(patch:Partial<CstProgress>)=>{state={...state,...patch};for(const listener of listeners)try{listener({...state})}catch{}};
 const save=()=>{if(job)writeJsonPref(prefs,KEY,job)};
 const run=async(confirmed=false)=>{
  if(backgroundTask){backgroundAbort?.abort();await backgroundTask}
  if(disposed)throw Error('插件已停止');if(active)throw Error('机构下载正在运行');if(!job)return;
  active=true;controller=new AbortController();const signal=controller.signal,token=++epoch;
  try{
   emit({phase:'running',message:'正在检查附件'});
   while(job.index<job.items.length&&!signal.aborted){
    const result=await gateway.attempt(job.items[job.index]!,signal,confirmed,{number:job.index+1,total:job.items.length});confirmed=false;
    if(signal.aborted||token!==epoch)break;
    const history=readJsonPref<unknown[]>(prefs,'fulltext.cstcloud.history',[]);
    writeJsonPref(prefs,'fulltext.cstcloud.history',[...history,{at:new Date().toISOString(),item:job.items[job.index],status:result.status,provider:result.provider,message:result.message}].slice(-200));
    emit({currentLabel:result.label,provider:result.provider,message:result.message});
    if(result.status==='paused'){save();emit({phase:'paused'});gateway.openVerification();return;}
    if(result.status==='saved')job.saved++;else if(result.status==='existing')job.existing++;else if(result.status==='failed')job.failed++;
    job.index++;save();emit({completed:job.index,pending:job.items.length-job.index,saved:job.saved,existing:job.existing,failed:job.failed});
   }
   if(!signal.aborted&&token===epoch)emit({phase:'completed',message:`完成：保存 ${job.saved} 篇，已有 ${job.existing} 篇，未获取 ${job.failed} 篇`});
  }catch{if(!signal.aborted&&token===epoch){save();emit({phase:'paused',message:'请求失败，任务已保留；稍后继续或打开认证窗口检查'});}}
  finally{active=false;controller=null;if(signal.aborted)emit({phase:'stopped',message:'已停止，可继续上次任务'});}
 };
 const startItems=async(items:ItemRef[])=>{
  if(active)throw Error('机构下载正在运行');
  const seen=new Set<string>();const refs=items.filter(i=>{const id=i.libraryId+'/'+i.itemKey;if(seen.has(id))return false;seen.add(id);return true}).map(i=>({libraryId:i.libraryId,itemKey:i.itemKey}));
  if(!refs.length)throw Error('请选择文献或收藏夹');
  job={items:refs,index:0,saved:0,existing:0,failed:0};save();emit({total:refs.length,completed:0,pending:refs.length,saved:0,existing:0,failed:0});await run();
 };
 const startCollection=async(collection:CollectionRef)=>{if(active)throw Error('机构下载正在运行');emit({phase:'scanning',message:'正在读取收藏夹'});try{await startItems(await options.list(collection))}catch(e){emit({phase:'stopped'});throw e}};
 return{
  async ensureFulltext(item,external,position,jobId){
   if(backgroundTask){backgroundAbort?.abort();await backgroundTask}
   if(active)throw Error('全文任务正在运行');if(disposed||external.aborted)throw Error('已停止');
   if(fieldJob!==jobId||fieldSignal!==external){fieldJob=jobId;fieldSignal=external;skippedProviders.clear()}
   active=true;controller=new AbortController();const abort=()=>controller?.abort();external.addEventListener('abort',abort,{once:true});const signal=controller.signal;
   try{
    const provider=await gateway.providerForItem?.(item);if(provider&&skippedProviders.has(provider))return{ok:false,added:false,message:'本次已跳过此出版商的认证入口'};
    let result=await gateway.attempt(item,signal,false,position);
    if(result.status==='paused'&&skippedProviders.has(result.provider))return{ok:false,added:false,message:'本次已跳过此出版商的认证入口'};
    while(result.status==='paused'&&!signal.aborted){
     emit({phase:'paused',currentLabel:result.label,provider:result.provider,message:result.message});gateway.openVerification();
     if(!gateway.waitForVerification||!await gateway.waitForVerification(signal)){skippedProviders.add(result.provider);break}
     result=await gateway.attempt(item,signal,true,position);
    }
    if(signal.aborted)throw Error('已停止');
    const history=readJsonPref<unknown[]>(prefs,'fulltext.cstcloud.history',[]);writeJsonPref(prefs,'fulltext.cstcloud.history',[...history,{at:new Date().toISOString(),item,status:result.status,provider:result.provider,message:result.message}].slice(-200));
    emit({phase:'idle',message:result.message});return{ok:result.status==='saved'||result.status==='existing',added:result.status==='saved',message:result.message};
   }finally{external.removeEventListener('abort',abort);controller=null;active=false}
  },
  authenticationStatus:()=>({...auth}),
  async testAuthentication(){if(active||backgroundBusy)throw Error('认证检查或条目补全正在运行，请稍后重试');if(!gateway.testAuthentication)throw Error('认证测试不可用');active=true;testing=true;controller=new AbortController();try{const message=remember(await gateway.testAuthentication(controller.signal));needsHuman=message!=='机构认证通过';return message}finally{active=false;testing=false;controller=null}},
  cancelAuthenticationTest(){if(testing)controller?.abort()},
  status:()=>({...state}),subscribe(listener){listeners.add(listener);listener({...state});return()=>{listeners.delete(listener)}},
  credentialStatus:()=>vault.status(),saveCredential:(a,p,auto)=>{vault.save(a,p,auto);authRevision++;backgroundAbort?.abort();needsHuman=false;auth={verified:false,checkedAt:null,message:'凭据已更新，未测试'};emit({})},clearCredential:()=>{vault.clear();authRevision++;backgroundAbort?.abort();auth={verified:false,checkedAt:null,message:'未保存'};emit({})},
  startItems,startCollection,startSelected:()=>startItems(options.selected()),
  async startCurrentCollection(){const collection=options.currentCollection();if(!collection)throw Error('请先选择收藏夹');await startCollection(collection)},
  resume:()=>run(state.phase==='paused'),stop(){controller?.abort();if(!active)emit({phase:'stopped',message:'已停止，可继续上次任务'})},
  openVerification:()=>gateway.openVerification(),dispose(){disposed=true;epoch++;clearInterval(monitor);backgroundAbort?.abort();controller?.abort();gateway.dispose();listeners.clear()},
 };
}
