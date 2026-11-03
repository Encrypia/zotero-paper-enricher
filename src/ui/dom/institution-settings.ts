import type {InstitutionAccess,InstitutionConfig} from '../institution-access.js';
import type {DomDocument,DomElement} from './dom-types.js';
import {createElement} from './shared.js';
import {cstSettings} from './cst-settings.js';

export function institutionSettings(doc:DomDocument,access:InstitutionAccess):DomElement {
 const host=createElement(doc,'div',{className:'field'});host.setAttribute('id','institution-access');host.append(createElement(doc,'h3',{text:'机构认证通道'}));
 const provider=createElement(doc,'select',{className:'provider-select',ariaLabel:'机构认证通道'});
 for(const [value,label]of [['none','不启用'],['cstcloud','中国科技云（CSTCloud）'],['carsi','CARSI'],['proxy','机构代理']]){const option=createElement(doc,'option',{text:label});option.value=value!;provider.append(option);}
 const open=createElement(doc,'input',{ariaLabel:'打开 DOI 时使用机构代理'});open.setAttribute('type','checkbox');
 const label=createElement(doc,'label',{text:'打开 DOI 时使用机构代理'});label.append(open);
 const loginUrl=createElement(doc,'input',{ariaLabel:'机构登录地址'}),template=createElement(doc,'input',{ariaLabel:'机构代理模板'});
 loginUrl.setAttribute('type','text');loginUrl.setAttribute('placeholder','机构登录 HTTPS 地址');template.setAttribute('type','text');template.setAttribute('placeholder','代理模板：{url} 或 {doi}（自动进行 URL 编码）');
 const proxy=createElement(doc,'div');proxy.append(loginUrl,template);
 const login=createElement(doc,'button',{text:'机构登录'}),find=createElement(doc,'button',{text:'查找选中文献全文'}),stop=createElement(doc,'button',{text:'停止'}),status=createElement(doc,'span');stop.disabled=true;
 status.setAttribute('role','status');
 const controls=createElement(doc,'div',{className:'row'});controls.append(provider,label,login,find,stop);host.append(controls,proxy,status);
 const cst=access.cst?cstSettings(doc,access.cst):null;if(cst)host.append(cst);
 const sync=()=>{const config=access.read();provider.value=config.provider;open.checked=config.openDoi;open.disabled=config.provider!=='proxy';loginUrl.value=config.loginUrl;template.value=config.proxyTemplate;proxy.hidden=config.provider!=='proxy';if(cst)cst.hidden=config.provider!=='cstcloud';login.disabled=find.disabled=config.provider==='none';if(config.provider==='cstcloud'&&access.cst){const phase=access.cst.status().phase;stop.disabled=!['running','scanning','paused'].includes(phase);find.disabled=['running','scanning'].includes(phase);}};
 if(access.cst){const unsub=access.cst.subscribe(()=>sync());(doc as DomDocument&{defaultView?:{addEventListener(name:string,fn:()=>void,options?:unknown):void}}).defaultView?.addEventListener('unload',unsub,{once:true});}
 const save=()=>{try{access.write({provider:provider.value as InstitutionConfig['provider'],openDoi:open.checked,loginUrl:loginUrl.value,proxyTemplate:template.value});sync();status.textContent='配置已保存；登录状态由机构和出版社管理';return true}catch(error){status.textContent=String((error as Error).message);return false}};
 provider.addEventListener('change',()=>{proxy.hidden=provider.value!=='proxy';if(provider.value!=='proxy')save();else{login.disabled=find.disabled=true;status.textContent='填写机构登录地址和代理模板，按回车保存';}});
 open.addEventListener('change',save);for(const field of [loginUrl,template])field.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();save();}});
 login.addEventListener('click',()=>{try{access.openLogin();status.textContent=provider.value==='cstcloud'&&access.cst?'请在认证窗口完成验证后继续':'请在出版社选择机构并完成认证'}catch(error){status.textContent=String((error as Error).message)}});
 find.addEventListener('click',()=>{find.disabled=provider.disabled=open.disabled=login.disabled=loginUrl.disabled=template.disabled=true;stop.disabled=false;status.textContent='正在查找全文';void access.findSelected().then(message=>{status.textContent=message}).catch(error=>{status.textContent=String((error as Error).message)}).finally(()=>{provider.disabled=open.disabled=login.disabled=loginUrl.disabled=template.disabled=false;stop.disabled=true;sync();});});
 stop.addEventListener('click',()=>{access.stop();stop.disabled=true;status.textContent='正在停止…';});sync();return host;
}
