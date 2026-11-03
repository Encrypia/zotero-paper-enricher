import type {InstitutionAccess} from '../institution-access.js';
import type {DomDocument,DomElement} from './dom-types.js';
import {createElement} from './shared.js';
const INSTITUTION_LABEL='中国科学院大学（CSTCloud）';

/** Authentication only; downloads belong to the scan's Fulltext column. */
export function institutionSettings(doc:DomDocument,access:InstitutionAccess):DomElement{
 const host=createElement(doc,'div',{className:'field'});host.setAttribute('id','institution-access');host.append(createElement(doc,'h3',{text:'机构认证'}));
 const row=createElement(doc,'div',{className:'row'}),provider=createElement(doc,'select',{ariaLabel:'机构选择'});
 for(const [value,label]of [['none','不启用'],['cstcloud',INSTITUTION_LABEL]]){const option=createElement(doc,'option',{text:label});option.value=value!;provider.append(option)}
 provider.value=access.read().provider;
 const account=createElement(doc,'input',{ariaLabel:'机构账号'}),password=createElement(doc,'input',{ariaLabel:'机构密码'});
 account.setAttribute('type','text');account.setAttribute('placeholder','账号');password.setAttribute('type','password');password.setAttribute('placeholder','密码');
 account.setAttribute('autocomplete','off');password.setAttribute('autocomplete','off');
 const save=createElement(doc,'button',{text:'保存'}),test=createElement(doc,'button',{text:'测试'}),status=createElement(doc,'span',{ariaLabel:'认证状态'});status.setAttribute('role','status');
 type Result='unknown'|'success'|'failure';
 const saveMark=createElement(doc,'span'),testMark=createElement(doc,'span');save.append(saveMark);test.append(testMark);
 const mark=(button:DomElement,icon:DomElement,result:Result)=>{const symbols={unknown:'?',success:'√',failure:'x'},colors={unknown:'#0969da',success:'#1a7f37',failure:'#cf222e'};icon.textContent=` ${symbols[result]}`;icon.setAttribute('style',`color:${colors[result]};font-weight:normal`);icon.setAttribute('aria-hidden','true');button.setAttribute('data-state',result);button.title=result==='success'?'已确认':result==='failure'?'失败':'未确认'};
 let revision=0,pending=false;mark(test,testMark,'unknown');
 row.append(provider,account,password,save,test,status);host.append(row);
 const sync=()=>{const s=access.cst?.credentialStatus();account.setAttribute('placeholder',s?.accountHint||'账号');status.textContent=provider.value==='none'?'未启用':s?.saved?'已保存，未测试':'未保存';mark(save,saveMark,s?.saved?'success':'unknown');save.disabled=!s?.available;test.disabled=pending||!s?.saved||provider.value!=='cstcloud'||!!account.value||!!password.value;};
 const persist=()=>{revision++;mark(test,testMark,'unknown');try{access.write({...access.read(),provider:provider.value==='cstcloud'?'cstcloud':'none'});if(account.value||password.value){if(!access.cst)throw Error('本机加密服务不可用');access.cst.saveCredential(account.value,password.value,true);if(!access.cst.credentialStatus().saved)throw Error('账号密码未保存');account.value=password.value=''}sync()}catch(e){mark(save,saveMark,'failure');status.textContent=(e as Error).message}};
 save.addEventListener('click',persist);provider.addEventListener('change',()=>{revision++;mark(test,testMark,'unknown');access.write({...access.read(),provider:provider.value==='cstcloud'?'cstcloud':'none'});sync()});
 for(const input of [account,password])input.addEventListener('input',()=>{revision++;mark(save,saveMark,'unknown');mark(test,testMark,'unknown');status.textContent='未保存';test.disabled=true});
 for(const input of [account,password])input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();persist()}});
 test.addEventListener('click',()=>{if(!access.cst||test.disabled)return;const current=revision;pending=true;test.disabled=true;mark(test,testMark,'unknown');status.textContent='正在认证';void access.cst.testAuthentication().then(message=>{if(current!==revision)return;status.textContent=message;mark(test,testMark,message==='机构认证通过'?'success':/验证码|待完成|请完成|需完成/.test(message)?'unknown':'failure')}).catch(e=>{if(current!==revision)return;mark(test,testMark,'failure');status.textContent=(e as Error).message}).finally(()=>{pending=false;test.disabled=!access.cst?.credentialStatus().saved||provider.value!=='cstcloud'||!!account.value||!!password.value})});
 sync();return host;
}
