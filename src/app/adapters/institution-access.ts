import type {InstitutionAccess,InstitutionConfig} from '../../ui/institution-access.js';
import type {RuntimeItem,RuntimeZotero} from '../runtime.js';
import {pickLocalPdf} from './cst-native.js';
import {automaticPdfDisabled} from './cst-policy.js';
import {primaryLocalPdf,hasPdfAttachmentRecord} from './primary-pdf.js';
import {readJsonPref,writeJsonPref,type PrefAccess} from './prefs.js';
import {normalizeDoi} from '../../modules/storage/index.js';
import type {ConnectorHandoff} from './connector-handoff.js';
import {isSupportedItemType} from '../item-route.js';

export const INSTITUTION_KEY='fulltext.institution';
/** 「查找全文」同时打开的外部浏览器数量；默认 3。 */
export const EXTERNAL_CONCURRENCY_KEY='fulltext.externalConcurrency';
export const DEFAULT_EXTERNAL_CONCURRENCY=3;
export const MIN_EXTERNAL_CONCURRENCY=1;
export const MAX_EXTERNAL_CONCURRENCY=10;
/** 夹到 1–10 的整数；非法值回退默认 3。 */
export function normalizeExternalConcurrency(value:unknown):number{
 const number=typeof value==='number'?value:Number(value);
 if(!Number.isFinite(number))return DEFAULT_EXTERNAL_CONCURRENCY;
 return Math.min(MAX_EXTERNAL_CONCURRENCY,Math.max(MIN_EXTERNAL_CONCURRENCY,Math.round(number)));
}
const defaults:InstitutionConfig={provider:'none',openDoi:true,loginUrl:'',proxyTemplate:''};
const portals={cstcloud:'https://aai.cstcloud.net/',carsi:'https://www.carsi.edu.cn/'};
function httpsUrl(value:string):string {
 const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password)throw Error('机构地址必须是无账号密码的 HTTPS 地址');return url.href;
}
/** 把任意检索地址包进学校代理（仅 proxy 通道）；其他通道原样返回。 */
export function applyInstitutionProxy(config:InstitutionConfig,link:string):string {
 const url=httpsUrl(link);
 if(config.provider!=='proxy')return url;
 if(!config.proxyTemplate.includes('{url}'))return url;
 return httpsUrl(config.proxyTemplate.replaceAll('{url}',encodeURIComponent(url)));
}
export function institutionDoiUrl(config:InstitutionConfig,doi:string):string {
 const clean=normalizeDoi(doi);if(!clean)throw Error('DOI 无效');const url='https://doi.org/'+clean;
 if(config.provider!=='proxy')return url;
 if(!config.proxyTemplate.includes('{url}')&&!config.proxyTemplate.includes('{doi}'))throw Error('机构代理模板需要包含 {url} 或 {doi}');
 return httpsUrl(config.proxyTemplate.replaceAll('{url}',encodeURIComponent(url)).replaceAll('{doi}',encodeURIComponent(clean)));
}
export function createInstitutionAccess(prefs:PrefAccess,zotero:RuntimeZotero,cst?:InstitutionAccess['cst'],connector?:ConnectorHandoff){
 let busy=false,stopped=false;
 let pending:Promise<unknown>=Promise.resolve();
 const ensureFulltext:NonNullable<InstitutionAccess['ensureFulltext']>=(ref,ctx,_position)=>{
  const task=pending.then(async()=>{
   if(ctx.signal.aborted)throw Error('已停止');
   const item=await zotero.Items?.getByLibraryAndKeyAsync(ref.libraryId,ref.itemKey);
   if(!item||item.deleted)return{ok:false,added:false,message:'原条目已不可用'};
   if(item.itemType==='thesis')return{ok:false,added:false,message:'学位论文不走 DOI 全文通道，请用「机构权限检索」打开中文库'};
   if(item.itemType!=='journalArticle')return{ok:false,added:false,message:'不支持该条目类型'};
   await (item as RuntimeItem&{loadDataType?(type:string):Promise<void>}).loadDataType?.('childItems');
   if(await primaryLocalPdf(zotero,item))return{ok:true,added:false,message:'已有本地 PDF'};
   // 附件记录里有 PDF、本地文件没同步下来：当作已有 PDF，不取回也不重复下载。
   if(await hasPdfAttachmentRecord(zotero,item))return{ok:true,added:false,message:'已有 PDF 附件（本地文件尚未同步，按已有处理，不再下载）'};
   // 机构认证/内置浏览器已取消：查找全文只把 DOI 交给外部浏览器，由用户下载。
   const doi=normalizeDoi(item.getField('DOI'));
   if(!doi)return{ok:false,added:false,message:'无 DOI'};
   if(ctx.signal.aborted)throw Error('已停止');
   return{ok:false,added:false,message:'外部浏览器',pending:true,externalUrl:`https://doi.org/${doi}`};
  });
  pending=task.catch(()=>{});return task;
 };
 const record=(action:string,details:Record<string,unknown>)=>{const rows=readJsonPref<unknown[]>(prefs,'fulltext.institution.history',[]);writeJsonPref(prefs,'fulltext.institution.history',[...rows,{at:new Date().toISOString(),action,...details}].slice(-50));};
 const read=():InstitutionConfig=>{const value=readJsonPref<Partial<InstitutionConfig>>(prefs,INSTITUTION_KEY,{});return{provider:['none','cstcloud','carsi','proxy'].includes(value.provider??'')?value.provider!:defaults.provider,openDoi:value.openDoi!==false,loginUrl:typeof value.loginUrl==='string'?value.loginUrl:'',proxyTemplate:typeof value.proxyTemplate==='string'?value.proxyTemplate:''};};
 const access:InstitutionAccess={
 cst,
 subscribeFulltext:connector?.subscribe,
 async openFulltext(ref,position){
  if(connector)await connector.prepare(ref,position);
  const item=await zotero.Items?.getByLibraryAndKeyAsync(ref.libraryId,ref.itemKey),doi=normalizeDoi(item?item.getField('DOI'):'');
  if(!doi)throw Error('原条目没有有效 DOI');
  if(!zotero.launchURL)throw Error('浏览器打开通道不可用');
  zotero.launchURL(institutionDoiUrl(read(),doi));
 },
 ensureFulltext,
 importLocalPdf(ref,signal){
  const task=pending.then(async()=>{
   if(signal.aborted)throw Error('已停止');
   const item=await zotero.Items?.getByLibraryAndKeyAsync(ref.libraryId,ref.itemKey);
   if(!item||item.deleted||!isSupportedItemType(item.itemType))return{ok:false,message:'原条目已不可用'};
   await (item as RuntimeItem&{loadDataType?(type:string):Promise<void>}).loadDataType?.('childItems');
   if(await primaryLocalPdf(zotero,item))return{ok:true,message:'已有本地 PDF'};
   if(await pickLocalPdf(zotero,item,signal))return{ok:true,message:'PDF 已保存到原条目'};
   return await primaryLocalPdf(zotero,item)?{ok:true,message:'已有本地 PDF'}:{ok:false,message:'未选择 PDF'};
  });
  pending=task.catch(()=>{});return task;
 },
 read,
 write(config){
  if(!['none','cstcloud','carsi','proxy'].includes(config.provider))throw Error('未知机构认证通道');
  if(config.provider==='proxy'){httpsUrl(config.loginUrl);institutionDoiUrl(config,'10.1000/test');}
  const safe={provider:config.provider,openDoi:!!config.openDoi,loginUrl:config.provider==='proxy'?config.loginUrl.trim():'',proxyTemplate:config.provider==='proxy'?config.proxyTemplate.trim():''};
  writeJsonPref(prefs,INSTITUTION_KEY,safe);record('config_saved',{provider:safe.provider,openDoi:safe.openDoi});
 },
 openLogin(){const config=read();if(config.provider==='none')throw Error('请先选择机构认证通道');if(config.provider==='cstcloud'&&cst){cst.openVerification();return}const url=config.provider==='proxy'?httpsUrl(config.loginUrl):portals[config.provider];if(!zotero.launchURL)throw Error('浏览器打开通道不可用');zotero.launchURL(url);record('login_page_opened',{provider:config.provider});},
 async findSelected(){
  if(busy)throw Error('全文查找正在运行');const config=read();if(config.provider==='none')throw Error('请先选择机构认证通道');
  if(config.provider==='cstcloud'&&cst){await cst.startSelected();return cst.status().message;}
  const attachments=zotero.Attachments;if(!attachments)throw Error('Zotero 全文查找接口不可用');
  const selected=zotero.getMainWindow?.()?.ZoteroPane?.getSelectedItems?.()??[];
  // 批量「查找可用全文」走的是 DOI 流程；学位论文用本地 PDF 或「机构权限检索」，不进这里。
const items=selected.filter(i=>i.itemType==='journalArticle'&&!i.deleted);if(!items.length)throw Error('请先在条目列表选择期刊论文');
  busy=true;stopped=false;let saved=0,existing=0,failed=0;
  try{for(const item of items){if(stopped)break;
   let hasPdf=false;for(const id of item.getAttachments()){const pdf=zotero.Items?.get(id);if(pdf&&pdf.attachmentContentType==='application/pdf'&&await pdf.fileExists()){hasPdf=true;break;}}
   if(hasPdf){existing++;continue;}
   if(automaticPdfDisabled(item.getField('DOI'))){failed++;continue;}
   try{
    // Institution lookup must not run unrelated OA/custom resolvers. In
    // particular, custom async resolvers may perform requests outside the
    // native onBeforeRequest cancellation hook.
    const resolvers=await attachments.getFileResolvers(item,['doi','url'],false);
    const doi=item.getField('DOI');if(config.provider==='proxy'&&doi)resolvers.unshift({pageURL:institutionDoiUrl(config,doi),accessMethod:'institution'});
    if(stopped)break;
    const result=await attachments.addFileFromURLs(item,resolvers,{onBeforeRequest:()=>{if(stopped)throw Error('用户已停止全文查找');}});
    if(result)saved++;else failed++;
   }catch{if(!stopped)failed++;}
  }}finally{busy=false;record('find_selected',{provider:config.provider,total:items.length,saved,existing,failed,stopped});}
  return `${stopped?'已停止；':''}已添加 ${saved} 篇，已有全文 ${existing} 篇，未获取 ${failed} 篇${failed?'；请通过出版社完成机构登录并确认订购权限后重试':''}`;
 },
 downloadState(){return cst?.downloadState?.()??{enabled:true,dir:''}},
 setDownloadEnabled(value){cst?.setDownloadEnabled?.(value)},
 setDownloadDir(dir){cst?.setDownloadDir?.(dir)},
 refreshDownloadDir(){return Promise.resolve(cst?.refreshDownloadDir?.()??{dir:''})},
 externalConcurrency(){return normalizeExternalConcurrency(readJsonPref<unknown>(prefs,EXTERNAL_CONCURRENCY_KEY,DEFAULT_EXTERNAL_CONCURRENCY))},
 setExternalConcurrency(value){writeJsonPref(prefs,EXTERNAL_CONCURRENCY_KEY,normalizeExternalConcurrency(value))},
 stop(){stopped=true;cst?.stop();},
 };
 return {...access,openUrl(url:string){const config=read();let target=url;if(config.openDoi&&config.provider!=='none'){const match=/^https:\/\/(?:dx\.)?doi\.org\/(.+)$/i.exec(url);if(match)target=institutionDoiUrl(config,match[1]!);}if(!zotero.launchURL)throw Error('浏览器打开通道不可用');zotero.launchURL(target);}};
}
