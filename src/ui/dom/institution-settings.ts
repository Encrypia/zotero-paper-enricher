import type {InstitutionAccess} from '../institution-access.js';
import type {CstAccess} from '../cst-access.js';
import type {DomDocument,DomElement} from './dom-types.js';
import {createElement} from './shared.js';
const subscriptions=new WeakMap<CstAccess,()=>void>();
export function disposeInstitutionSettings(access?:InstitutionAccess):void{if(access?.cst){subscriptions.get(access.cst)?.();subscriptions.delete(access.cst)}}
export function institutionSettings(doc:DomDocument,access:InstitutionAccess):DomElement{
 disposeInstitutionSettings(access);
 const host=createElement(doc,'div',{className:'field'});host.setAttribute('id','institution-access');host.append(createElement(doc,'h3',{text:'机构认证'}));
 const provider=createElement(doc,'select',{ariaLabel:'认证渠道'});
 for(const [value,label]of [['none','不启用'],['cstcloud','中国科学院大学（CSTCloud）']]){const option=createElement(doc,'option',{text:label});option.value=value!;provider.append(option)}
 provider.value=access.read().provider;
 const account=createElement(doc,'input',{ariaLabel:'机构账号'}),password=createElement(doc,'input',{ariaLabel:'机构密码'});
 account.setAttribute('type','text');password.setAttribute('type','password');
 account.setAttribute('placeholder','账号');password.setAttribute('placeholder','密码');
 for(const input of [account,password]){input.setAttribute('autocomplete','off');input.setAttribute('style','width:100%;min-width:0;box-sizing:border-box')}
 const save=createElement(doc,'button',{text:'保存'}),test=createElement(doc,'button',{text:'测试'});
 const saveDot=createElement(doc,'span'),testDot=createElement(doc,'span');save.append(saveDot);test.append(testDot);
 const mark=(button:DomElement,dot:DomElement,state:'unknown'|'success'|'failure',title:string)=>{
  dot.setAttribute('aria-hidden','true');dot.setAttribute('style',`display:inline-block;width:7px;height:7px;border-radius:50%;margin-left:10px;background:${state==='success'?'#1a7f37':state==='failure'?'#cf222e':'#b8bdc4'}`);
  button.setAttribute('data-state',state);button.title=title;button.setAttribute('aria-label',`${button===save?'保存':'测试'}：${title}`);
 };
 for(const [name,control,button]of [['认证渠道',provider,null],['账号',account,save],['密码',password,test]] as const){
  const row=createElement(doc,'div',{className:'institution-setting-row'});row.setAttribute('style','display:grid;grid-template-columns:72px minmax(0,1fr) 80px;align-items:center;gap:8px;margin:6px 0');
  row.append(createElement(doc,'span',{text:name}),control);if(button)row.append(button);host.append(row);
 }
 let revision=0,pending=false,localMessage='未测试',localVerified=false;
 const sync=()=>{
  const saved=access.cst?.credentialStatus(),auth=access.cst?.authenticationStatus?.();
  const dirty=!!account.value||!!password.value,enabled=provider.value==='cstcloud';
  account.setAttribute('placeholder',saved?.accountHint||'账号');
  mark(save,saveDot,saved?.saved&&!dirty?'success':'unknown',dirty?'凭据尚未保存':saved?.saved?'已保存':'未保存');
  const verified=!pending&&!dirty&&enabled&&(auth?.verified??localVerified);
  mark(test,testDot,verified?'success':'unknown',pending?'正在测试':dirty?'请先保存修改':enabled?(auth?.message??localMessage):'未启用');
  save.disabled=!saved?.available||pending;test.disabled=pending||dirty||!enabled||!access.cst;
 };
 const persist=()=>{
  revision++;localVerified=false;
  try{access.write({...access.read(),provider:provider.value==='cstcloud'?'cstcloud':'none'});
   if(account.value||password.value){if(!access.cst)throw Error('本机加密服务不可用');access.cst.saveCredential(account.value,password.value,true);if(!access.cst.credentialStatus().saved)throw Error('账号密码未保存');account.value=password.value=''}sync();
  }catch(e){mark(save,saveDot,'failure',(e as Error).message)}
 };
 save.addEventListener('click',persist);
 provider.addEventListener('change',()=>{revision++;localVerified=false;access.write({...access.read(),provider:provider.value==='cstcloud'?'cstcloud':'none'});sync()});
 for(const input of [account,password]){
  input.addEventListener('input',()=>{revision++;localVerified=false;sync()});
  input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();persist()}});
 }
 test.addEventListener('click',()=>{
  if(!access.cst||test.disabled)return;const current=revision;pending=true;sync();
  void access.cst.testAuthentication().then(message=>{if(current!==revision)return;localMessage=message;localVerified=message==='机构认证通过'}).catch(e=>{if(current!==revision)return;localMessage=(e as Error).message;localVerified=false}).finally(()=>{pending=false;sync()});
 });
 sync();if(access.cst)subscriptions.set(access.cst,access.cst.subscribe(()=>sync()));return host;
}
