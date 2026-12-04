import type {InstitutionAccess} from '../institution-access.js';
import type {DomDocument,DomElement} from './dom-types.js';
import {createElement} from './shared.js';

/** 机构认证已取消：设置页关闭/重建时无需退订后台状态。 */
export function disposeInstitutionSettings(_access?:InstitutionAccess):void{}

/**
 * 「查找全文（外部浏览器）」设置。
 *
 * 机构认证（渠道/账号/密码）已移除：查找全文中只打开外部浏览器，
 * 用户下载后由下方「浏览器下载 PDF 检测」自动归位。这里只保留
 * 外部浏览器并发数、下载检测开关与下载目录。
 */
export function institutionSettings(doc:DomDocument,access:InstitutionAccess):DomElement{
 const host=createElement(doc,'div',{className:'field'});
 host.setAttribute('id','institution-access');
 host.append(createElement(doc,'h3',{text:'查找全文（外部浏览器）'}));
 const note=createElement(doc,'div',{text:'只打开外部浏览器（doi.org），由你下载；下载完成后插件从下载目录自动导入并归位到条目。'});
 note.setAttribute('style','color:GrayText;margin:0 0 8px');
 host.append(note);

 const row=(label:string,control:DomElement):DomElement=>{
  const line=createElement(doc,'div',{className:'institution-setting-row'});
  line.setAttribute('style','display:grid;grid-template-columns:96px minmax(0,1fr);align-items:center;gap:8px;margin:6px 0');
  line.append(createElement(doc,'span',{text:label}),control);
  return line;
 };

 // —— 同时打开的外部浏览器数量（1–10，默认 3）——
 const concurrencyHint='同时打开的外部浏览器数量（1–10，默认 3）';
 const concurrency=createElement(doc,'input',{ariaLabel:concurrencyHint});
 concurrency.setAttribute('type','number');
 concurrency.setAttribute('min','1');
 concurrency.setAttribute('max','10');
 concurrency.setAttribute('step','1');
 concurrency.setAttribute('style','width:100%;box-sizing:border-box');
 concurrency.setAttribute('title',concurrencyHint);
 concurrency.value=String(access.externalConcurrency?.()??3);
 concurrency.addEventListener('change',()=>{
  const raw=Math.round(Number(concurrency.value));
  const next=Number.isFinite(raw)?Math.min(10,Math.max(1,raw)):3;
  concurrency.value=String(next);
  try{access.setExternalConcurrency?.(next)}catch{/* 保存失败保持界面值 */}
 });
 const concurrencyRow=row('外部浏览器并发',concurrency);
 concurrencyRow.setAttribute('id','external-concurrency-row');
 host.append(concurrencyRow);

 // —— 浏览器下载 PDF 检测（开关 / 目录 / 获取）——
 const downloadRow=createElement(doc,'div',{className:'download-detect-row'});
 downloadRow.setAttribute('id','download-detect-row');
 downloadRow.setAttribute('style','display:flex;align-items:center;gap:10px;margin-top:8px;flex-wrap:wrap');
 const downloadToggle=createElement(doc,'input',{ariaLabel:'开启浏览器下载PDF检测'});
 downloadToggle.setAttribute('type','checkbox');
 const downloadLabel=createElement(doc,'label',{text:'浏览器下载 PDF 检测'});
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
  const state=access.downloadState?.()??{enabled:true,dir:''};
  downloadToggle.checked=state.enabled;
  if((doc as unknown as {activeElement?:unknown}).activeElement!==downloadDirText)downloadDirText.value=state.dir;
  downloadDirText.setAttribute('title',state.dir||'未设置');
 };
 downloadToggle.addEventListener('change',()=>{try{access.setDownloadEnabled?.(downloadToggle.checked===true)}catch{}renderDownload()});
 const commitDir=()=>{
  try{
   access.setDownloadDir?.(downloadDirText.value.trim());
   downloadHint.textContent=downloadDirText.value.trim()?'已保存':'已清除';
  }catch(error){downloadHint.textContent=`保存失败：${(error as Error).message}`}
 };
 downloadDirText.addEventListener('change',commitDir);
 downloadDirText.addEventListener('keydown',(event)=>{if(event.key==='Enter'){event.preventDefault();commitDir()}});
 downloadRefresh.addEventListener('click',()=>{
  downloadRefresh.disabled=true;downloadHint.textContent='正在获取…';
  void Promise.resolve(access.refreshDownloadDir?.()).then((result)=>{
   const dir=result&&typeof result==='object'?result.dir:'';
   const error=result&&typeof result==='object'?result.error:'';
   if(dir){try{access.setDownloadDir?.(dir)}catch{}downloadDirText.value=dir;downloadHint.textContent='已获取'}
   else{downloadHint.textContent=error||'未找到，请手动填写'}
   renderDownload();
  }).catch((error:unknown)=>{downloadHint.textContent=`获取失败：${(error as Error).message}`}).finally(()=>{downloadRefresh.disabled=false});
 });
 downloadRow.append(downloadLabel,downloadDirText,downloadRefresh,downloadHint);
 host.append(downloadRow);

 renderDownload();
 return host;
}
