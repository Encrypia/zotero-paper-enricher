import type {InstitutionAccess} from '../institution-access.js';
import type {CstAccess} from '../cst-access.js';
import type {DomDocument,DomElement} from './dom-types.js';
import {createElement} from './shared.js';
const INSTITUTION_LABEL='中国科学院大学（CSTCloud）';

/** 设置页关闭或重建时，务必退订运行时认证状态，避免旧 DOM 被后台检查回调改写。 */
const subscriptions=new WeakMap<CstAccess,()=>void>();
export function disposeInstitutionSettings(access?:InstitutionAccess):void{if(access?.cst){subscriptions.get(access.cst)?.();subscriptions.delete(access.cst)}}

/**
 * 机构认证设置。
 *
 * 布局：三行，渠道 / 账号+保存 / 密码+测试：
 *   认证渠道 | 下拉
 *   账号     | 输入框 | 保存
 *   密码     | 输入框 | 测试
 *
 * 状态只用按钮右侧圆点表示：绿色=已保存 / 已测试通过，灰色=未完成；
 * 不再常驻文字说明，失败原因放在按钮悬停提示里。只有出错时才显示一行错误。
 *
 * 账号不做遮蔽（本机设置页，便于核对）；密码保存后保留在输入框内便于修改，
 * 但重新打开设置页不回填，避免明文长期暴露。
 * 认证只回答"会话是否有效"；下载属于条目右键「查找全文」，补全窗口的全文列只做本地检测，两处都不在本区块触发。
 */
export function institutionSettings(doc:DomDocument,access:InstitutionAccess):DomElement{
 disposeInstitutionSettings(access);
 const host=createElement(doc,'div',{className:'field'});host.setAttribute('id','institution-access');host.append(createElement(doc,'h3',{text:'机构认证'}));

 const provider=createElement(doc,'select',{ariaLabel:'认证渠道'});
 for(const [value,label]of [['none','不启用'],['cstcloud',INSTITUTION_LABEL]]){const option=createElement(doc,'option',{text:label});option.value=value!;provider.append(option)}
 provider.value=access.read().provider;

 const account=createElement(doc,'input',{ariaLabel:'机构账号'}),password=createElement(doc,'input',{ariaLabel:'机构密码'});
 account.setAttribute('type','text');account.setAttribute('placeholder','账号');password.setAttribute('type','password');password.setAttribute('placeholder','密码');
 for(const input of [account,password]){input.setAttribute('autocomplete','off');input.setAttribute('style','min-width:0;width:100%;box-sizing:border-box')}

 const save=createElement(doc,'button',{text:'保存'}),test=createElement(doc,'button',{text:'测试'});
 const dot=(button:DomElement):DomElement=>{const mark=createElement(doc,'span');mark.setAttribute('aria-hidden','true');button.append(mark);return mark};
 const saveDot=dot(save),testDot=dot(test);
 /** 绿色圆点=该项已完成；灰色=未完成。原因只放 title，不写常驻文字。 */
 const paint=(button:DomElement,mark:DomElement,green:boolean,title:string,label:string):void=>{
  mark.setAttribute('style',`display:inline-block;width:7px;height:7px;border-radius:50%;margin-left:10px;vertical-align:middle;background:${green?'#1a7f37':'#b8bdc4'}`);
  button.setAttribute('data-state',green?'success':'unknown');button.title=title;button.setAttribute('aria-label',`${label}：${title}`);
 };

 const row=(label:string,control:DomElement,button:DomElement|null):DomElement=>{
  const line=createElement(doc,'div',{className:'institution-setting-row'});
  line.setAttribute('style','display:grid;grid-template-columns:72px minmax(0,1fr) 84px;align-items:center;gap:8px;margin:6px 0');
  line.append(createElement(doc,'span',{text:label}),control,button??createElement(doc,'span',{text:''}));
  return line;
 };
 host.append(row('认证渠道',provider,null),row('账号',account,save),row('密码',password,test));

 /** 仅用于错误提示，正常状态保持隐藏（不占位、不写文字）。 */
 const hint=createElement(doc,'div',{ariaLabel:'认证提示'});
 hint.setAttribute('role','status');
 hint.setAttribute('style','font-size:12px;color:#cf222e;margin:2px 0 0;min-width:0;overflow-wrap:anywhere');
 hint.hidden=true;host.append(hint);
 const showError=(message:string):void=>{hint.textContent=message;hint.hidden=!message};
 const clearError=():void=>showError('');

 /** 账号+密码的轻量指纹：仅用于判断凭据有没有被改过，非安全用途。 */
 const fingerprint=(a:string,p:string):string=>{let h=5381;const s=a+'\u0000'+p;for(let i=0;i<s.length;i++)h=((h*33)^s.charCodeAt(i))>>>0;return h.toString(16)};

 let revision=0,pending=false,dirty=false,probeNote='';
 const sync=()=>{
  const s=access.cst?.credentialStatus(),auth=access.cst?.authenticationStatus?.();
  const enabled=provider.value==='cstcloud',saved=!!s?.saved;
  // 已保存的账号/密码回填，方便核对与直接修改；用户正在编辑（dirty）时不覆盖。
  if(enabled&&!dirty){const stored=access.cst?.savedCredential?.();if(stored&&!account.value)account.value=stored.account;if(stored&&!password.value)password.value=stored.password}
  paint(save,saveDot,saved&&!dirty,dirty?'有未保存的修改':saved?'已保存':'未保存','保存');
  const verify=access.cst?.verifyState?.();
  const verifyOk=!!verify&&verify.hash===fingerprint(account.value,password.value)&&verify.result==='success';
  const verified=!pending&&!dirty&&enabled&&saved&&((auth?.verified??false)||verifyOk);
  const detail=pending?'正在测试':dirty?'有未保存的修改':!enabled?'未启用':!saved?'未保存凭据':(auth?.message??'未测试')+(probeNote?` · ${probeNote}`:'');
  paint(test,testDot,verified,detail,'测试');
  save.disabled=!s?.available||pending;
  test.disabled=pending||dirty||!enabled||!saved||!access.cst;
 };

 const persist=()=>{
  revision++;clearError();
  try{
   access.write({...access.read(),provider:provider.value==='cstcloud'?'cstcloud':'none'});
   if(account.value||password.value){
    if(!access.cst)throw Error('本机加密服务不可用');
    access.cst.saveCredential(account.value,password.value,true);
    if(!access.cst.credentialStatus().saved)throw Error('账号密码未保存');
   }
   account.value=account.value.trim();dirty=false;sync();
  }catch(e){showError((e as Error).message);sync()}
 };

 save.addEventListener('click',persist);
 provider.addEventListener('change',()=>{revision++;clearError();access.write({...access.read(),provider:provider.value==='cstcloud'?'cstcloud':'none'});dirty=false;sync()});
 for(const input of [account,password]){
  input.addEventListener('input',()=>{revision++;dirty=true;clearError();sync()});
  input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();persist()}});
 }

 test.addEventListener('click',()=>{
  if(!access.cst||test.disabled)return;
  const current=revision;pending=true;clearError();sync();
  void access.cst.testAuthentication().then(async message=>{
   if(current!==revision)return;
   const pass=String(message).startsWith('机构认证通过');
   try{access.cst?.saveVerifyState?.({hash:fingerprint(account.value,password.value),result:pass?'success':'failure',at:new Date().toISOString()})}catch{}
   // 会话结论之外再探测各出版社能否后台取 PDF；结果只写进悬停提示，不占界面文字。
   try{
    const probe=await access.cst?.probePublishers();
    if(probe){
     access.cst?.savePublisherProbe?.({at:new Date().toISOString(),blocked:probe.blocked,message:probe.message});
     const blocked=probe.blocked.length,total=blocked+Math.max(0,(probe.message.match(/✓/g)??[]).length);
     probeNote=`${Math.max(0,total-blocked)} 个可后台获取，${blocked} 个需外部浏览器`;
    }
   }catch{}
  }).catch(e=>{if(current!==revision)return;showError((e as Error).message)}).finally(()=>{if(current===revision){pending=false;sync()}});
 });

 // —— 浏览器下载 PDF 检测（开关 / 目录 / 获取）——
 const downloadRow=createElement(doc,'div',{className:'download-detect-row'});
 downloadRow.setAttribute('id','download-detect-row');
 downloadRow.setAttribute('style','display:flex;align-items:center;gap:10px;margin-top:8px;flex-wrap:wrap');
 const downloadToggle=createElement(doc,'input',{ariaLabel:'开启浏览器下载PDF检测'});
 downloadToggle.setAttribute('type','checkbox');
 const downloadLabel=createElement(doc,'label',{text:'开启浏览器下载PDF检测'});
 downloadLabel.setAttribute('style','display:inline-flex;align-items:center;gap:6px;cursor:pointer');
 downloadLabel.append(downloadToggle);
 const downloadDirText=createElement(doc,'input',{ariaLabel:'浏览器下载目录'});
 downloadDirText.setAttribute('type','text');
 downloadDirText.setAttribute('placeholder','例如 E:\\Download（可手动填写）');
 downloadDirText.setAttribute('style','min-width:18em;flex:1 1 20em');
 const downloadRefresh=createElement(doc,'button',{text:'获取'});
 const downloadHint=createElement(doc,'span',{ariaLabel:'下载目录状态'});
 downloadHint.setAttribute('style','color:GrayText;min-width:0');
 const renderDownload=()=>{
  const state=access.cst?.downloadState?.()??{enabled:true,dir:''};
  downloadToggle.checked=state.enabled;
  if((doc as unknown as {activeElement?:unknown}).activeElement!==downloadDirText)downloadDirText.value=state.dir;
  downloadDirText.setAttribute('title',state.dir||'未设置');
 };
 downloadToggle.addEventListener('change',()=>{try{access.cst?.setDownloadEnabled?.(downloadToggle.checked===true)}catch{}renderDownload()});
 const commitDir=()=>{try{access.cst?.setDownloadDir?.(downloadDirText.value.trim());downloadHint.textContent=downloadDirText.value.trim()?'已保存':'已清除'}catch(e){downloadHint.textContent=`保存失败：${(e as Error).message}`}};
 downloadDirText.addEventListener('change',commitDir);
 downloadDirText.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();commitDir()}});
 downloadRefresh.addEventListener('click',()=>{downloadRefresh.disabled=true;downloadHint.textContent='正在获取…';
  void Promise.resolve(access.cst?.refreshDownloadDir?.()).then(result=>{
   const dir=result&&typeof result==='object'?result.dir:'',error=result&&typeof result==='object'?result.error:'';
   if(dir){downloadDirText.value=dir;downloadHint.textContent='已获取'}
   else{downloadHint.textContent=error||'未找到，请手动填写'}
   renderDownload();
  }).catch(e=>{downloadHint.textContent=`获取失败：${(e as Error).message}`}).finally(()=>{downloadRefresh.disabled=false})});
 downloadRow.append(downloadLabel,downloadDirText,downloadRefresh,downloadHint);
 host.append(downloadRow);

 // —— 「查找全文」同时打开的外部浏览器数量（1–10，默认 3）——
 const concurrencyHint='同时打开的外部浏览器数量（1–10，默认 3）';
 const concurrency=createElement(doc,'input',{ariaLabel:concurrencyHint});
 concurrency.setAttribute('type','number');
 concurrency.setAttribute('min','1');
 concurrency.setAttribute('max','10');
 concurrency.setAttribute('step','1');
 concurrency.setAttribute('style','width:100%;box-sizing:border-box');
 concurrency.setAttribute('title',concurrencyHint);
 const clampConcurrency=():number=>{const raw=Math.round(Number(concurrency.value));return Number.isFinite(raw)?Math.min(10,Math.max(1,raw)):3};
 concurrency.value=String(access.externalConcurrency?.()??3);
 concurrency.addEventListener('change',()=>{
  const next=clampConcurrency();
  concurrency.value=String(next);
  try{access.setExternalConcurrency?.(next)}catch{}
 });
 const concurrencyRow=row('外部浏览器',concurrency,null);
 concurrencyRow.setAttribute('title',concurrencyHint);
 concurrencyRow.setAttribute('id','external-concurrency-row');
 host.append(concurrencyRow);

 renderDownload();sync();
 if(access.cst)subscriptions.set(access.cst,access.cst.subscribe(()=>sync()));
 return host;
}
