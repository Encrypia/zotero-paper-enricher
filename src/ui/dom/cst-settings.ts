import type {CstAccess} from '../cst-access.js';
import type {DomDocument,DomElement} from './dom-types.js';
import {createElement} from './shared.js';

export function cstSettings(doc:DomDocument,access:CstAccess):DomElement{
 const host=createElement(doc,'div'),account=createElement(doc,'input',{ariaLabel:'科技云机构邮箱'}),password=createElement(doc,'input',{ariaLabel:'科技云密码'});
 account.setAttribute('type','text');account.setAttribute('placeholder','机构邮箱');account.setAttribute('autocomplete','off');
 password.setAttribute('type','password');password.setAttribute('placeholder','密码（仅本机加密保存）');password.setAttribute('autocomplete','off');
 const auto=createElement(doc,'input');auto.setAttribute('type','checkbox');const autoLabel=createElement(doc,'label',{text:'自动登录 CSTCloud'});autoLabel.append(auto);
 const save=createElement(doc,'button',{text:'加密保存'}),clear=createElement(doc,'button',{text:'删除凭据'}),credentialStatus=createElement(doc,'span');
 const credentialRow=createElement(doc,'div',{className:'row'});credentialRow.append(account,password,autoLabel,save,clear,credentialStatus);
 const syncCredential=()=>{const s=access.credentialStatus();auto.checked=s.autoLogin;account.setAttribute('placeholder',s.accountHint||'机构邮箱');save.disabled=!s.available;credentialStatus.textContent=s.available?(s.saved?'已在本机加密保存':'未保存凭据'):'本机加密服务不可用';};
 save.addEventListener('click',()=>{try{access.saveCredential(account.value,password.value,auto.checked);account.value=password.value='';syncCredential()}catch(e){credentialStatus.textContent=(e as Error).message}});
 clear.addEventListener('click',()=>{access.clearCredential();account.value=password.value='';syncCredential()});
 const collection=createElement(doc,'button',{text:'下载当前收藏夹缺失全文'}),resume=createElement(doc,'button',{text:'认证完成后继续'}),verify=createElement(doc,'button',{text:'打开认证窗口'});
 const progress=createElement(doc,'progress'),status=createElement(doc,'span');status.setAttribute('role','status');const row=createElement(doc,'div',{className:'row'});row.append(collection,resume,verify,progress,status);host.append(credentialRow,row);
 const invoke=(operation:()=>Promise<void>|void)=>{try{void Promise.resolve(operation()).catch(e=>{status.textContent=(e as Error).message})}catch(e){status.textContent=(e as Error).message}};
 collection.addEventListener('click',()=>invoke(()=>access.startCurrentCollection()));resume.addEventListener('click',()=>invoke(()=>access.resume()));verify.addEventListener('click',()=>invoke(()=>access.openVerification()));
 const unsubscribe=access.subscribe(s=>{const busy=s.phase==='running'||s.phase==='scanning';collection.disabled=busy;resume.disabled=busy||s.pending===0;progress.setAttribute('max',String(Math.max(s.total,1)));progress.setAttribute('value',String(s.completed));status.textContent=`${s.completed}/${s.total} ${s.message}`;status.title=s.currentLabel;});
 (doc as DomDocument&{defaultView?:{addEventListener(name:string,fn:()=>void,options?:unknown):void}}).defaultView?.addEventListener('unload',unsubscribe,{once:true});
 syncCredential();return host;
}
