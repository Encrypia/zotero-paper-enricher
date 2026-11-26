import type {InstitutionAccess} from '../institution-access.js';
import type {DomDocument,DomElement} from './dom-types.js';
import {createElement} from './shared.js';
const INSTITUTION_LABEL='中国科学院大学（CSTCloud）';

/**
 * 机构认证设置。
 *
 * 布局：3 列 × 2 行网格，避免账号/密码被挤成一列看不全：
 *   机构选择 | 账号 | 保存
 *   错误提示 | 密码 | 验证
 *
 * 账号不做遮蔽：保存后仍留在输入框里，方便核对与修改（本机设置页，不是共享界面）。
 * 密码保存后也保留在输入框内，但**重新打开设置页不回填**，避免明文长期暴露。
 * "验证"按钮靠 dirty 标记判断是否还有未保存修改，而不是靠输入框是否非空。
 *
 * 认证只负责"证明有权限"；下载属于补全的全文列，不在这里触发。
 */
export function institutionSettings(doc:DomDocument,access:InstitutionAccess):DomElement{
 const host=createElement(doc,'div',{className:'field'});host.setAttribute('id','institution-access');host.append(createElement(doc,'h3',{text:'机构认证'}));

 const grid=createElement(doc,'div',{className:'institution-grid'});
 grid.setAttribute('style','display:grid;grid-template-columns:minmax(180px,1fr) minmax(180px,1fr) auto;gap:8px 12px;align-items:center');

 const provider=createElement(doc,'select',{ariaLabel:'机构选择'});
 for(const [value,label]of [['none','不启用'],['cstcloud',INSTITUTION_LABEL]]){const option=createElement(doc,'option',{text:label});option.value=value!;provider.append(option)}
 provider.value=access.read().provider;

 const account=createElement(doc,'input',{ariaLabel:'机构账号'}),password=createElement(doc,'input',{ariaLabel:'机构密码'});
 account.setAttribute('type','text');account.setAttribute('placeholder','账号');password.setAttribute('type','password');password.setAttribute('placeholder','密码');
 account.setAttribute('autocomplete','off');password.setAttribute('autocomplete','off');
 account.setAttribute('style','min-width:0;width:100%');password.setAttribute('style','min-width:0;width:100%');

 const save=createElement(doc,'button',{text:'保存'}),test=createElement(doc,'button',{text:'验证'});

 // 错误提示框：平时为空但保留高度，避免出现错误时布局跳动。
 const status=createElement(doc,'div',{ariaLabel:'认证状态'});
 status.setAttribute('role','status');
 status.setAttribute('style','min-height:1.6em;line-height:1.6em;overflow-wrap:anywhere;min-width:0;user-select:text;-moz-user-select:text;cursor:text;white-space:nowrap;overflow:hidden;text-overflow:ellipsis');

 type Result='unknown'|'success'|'failure';
 const saveMark=createElement(doc,'span'),testMark=createElement(doc,'span');save.append(saveMark);test.append(testMark);
 const mark=(button:DomElement,icon:DomElement,result:Result)=>{const symbols={unknown:'?',success:'√',failure:'x'},colors={unknown:'#0969da',success:'#1a7f37',failure:'#cf222e'};icon.textContent=` ${symbols[result]}`;icon.setAttribute('style',`color:${colors[result]};font-weight:normal`);icon.setAttribute('aria-hidden','true');button.setAttribute('data-state',result);button.title=result==='success'?'已确认':result==='failure'?'失败':'未确认'};

 let revision=0,pending=false,dirty=false;mark(test,testMark,'unknown');

 // 行优先排布：机构选择 / 账号 / 保存，然后 提示框 / 密码 / 验证。
 grid.append(provider,account,save,status,password,test);

 host.append(grid);
 // CSTCloud 块下方：浏览器下载 PDF 检测（开关 / 目录 / 获取）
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

 /** 只显示一行摘要；完整内容放 title，鼠标悬停可看。 */
 const showStatus=(summary:string,detail?:string)=>{status.textContent=summary;status.setAttribute('title',detail??summary)};
  /** 账号+密码的轻量指纹：仅用于判断凭据有没有被改过，非安全用途。 */
 const credentialFingerprint=(a:string,p:string)=>{let h=5381;const s=a+'\u0000'+p;for(let i=0;i<s.length;i++)h=((h*33)^s.charCodeAt(i))>>>0;return h.toString(16)};
const sync=()=>{
  const s=access.cst?.credentialStatus();
  // 账号与密码都回填已保存的值：密码框仍是 type=password（圆点显示），可直接修改。
  if(provider.value==='cstcloud'&&!dirty){const saved=access.cst?.savedCredential();if(saved&&!account.value)account.value=saved.account;if(saved&&!password.value)password.value=saved.password}
  const lastProbe=access.cst?.publisherProbe?.();
  if(!dirty&&lastProbe&&provider.value==='cstcloud'){
   // 直接显示上次结果，不加“上次测试”前缀、不显示时间，也不改动验证标记。
   showStatus(`${lastProbe.blocked.length} 个出版商需外部打开`,lastProbe.message.split('；').join('\n'));
  }else{
   status.textContent=provider.value==='none'?'未启用':dirty?'有未保存的修改':s?.saved?'已保存，未验证':'未保存';
  }
  mark(save,saveMark,s?.saved&&!dirty?'success':'unknown');
  // 验证标记：凭据没变就沿用上次结论（√ / x），只有改了邮箱或密码才回到 ?。
  if(!dirty&&s?.saved&&access.cst?.verifyState){const state=access.cst.verifyState();
   const same=state&&state.hash===credentialFingerprint(account.value,password.value);
   mark(test,testMark,same?state.result:'unknown')}
  save.disabled=!s?.available;
  test.disabled=pending||!s?.saved||provider.value!=='cstcloud'||dirty;
 };
 const persist=()=>{revision++;mark(test,testMark,'unknown');try{access.write({...access.read(),provider:provider.value==='cstcloud'?'cstcloud':'none'});if(account.value||password.value){if(!access.cst)throw Error('本机加密服务不可用');access.cst.saveCredential(account.value,password.value,true);if(!access.cst.credentialStatus().saved)throw Error('账号密码未保存')}
   // 保存成功后保留输入值：账号便于核对，密码便于直接改；两者都不再清空。
   account.value=account.value.trim();dirty=false;sync()}catch(e){mark(save,saveMark,'failure');status.textContent=(e as Error).message}};
 save.addEventListener('click',persist);provider.addEventListener('change',()=>{revision++;mark(test,testMark,'unknown');access.write({...access.read(),provider:provider.value==='cstcloud'?'cstcloud':'none'});dirty=false;sync()});
 for(const input of [account,password])input.addEventListener('input',()=>{revision++;dirty=true;mark(save,saveMark,'unknown');mark(test,testMark,'unknown');status.textContent='有未保存的修改';test.disabled=true});
 for(const input of [account,password])input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();persist()}});


 test.addEventListener('click',()=>{if(!access.cst||test.disabled)return;const current=revision;pending=true;test.disabled=true;mark(test,testMark,'unknown');status.textContent='正在认证';void access.cst.testAuthentication((text)=>{try{showStatus(text,text)}catch{}}).then(async message=>{if(current!==revision)return;showStatus(message,message);
   const pass=message.startsWith('机构认证通过');
   try{access.cst?.saveVerifyState?.({hash:credentialFingerprint(account.value,password.value),result:pass?'success':'failure',at:new Date().toISOString()})}catch{}
   // 不论会话是否有效都扫描全部出版社：有开放获取的出版社仍可后台获取。
   try{
    const prefix=message.startsWith('机构认证通过')?'认证通过':'会话无效';
    status.textContent=`${prefix}，正在测试出版社…`;
    const probe=await access.cst?.probePublishers((text)=>{try{showStatus(text,text)}catch{}});
    if(probe){
     access.cst?.savePublisherProbe?.({at:new Date().toISOString(),blocked:probe.blocked,message:probe.message});
     const blockedCount=probe.blocked.length;
     const total=blockedCount+Math.max(0,(probe.message.match(/✓/g)??[]).length);
     showStatus(`${prefix}；${total-blockedCount} 个可后台获取，${blockedCount} 个需外部浏览器`,probe.message.split('；').join('\n'));
    }
   }
   catch(e){showStatus(`出版商测试失败：${(e as Error).message}`)}
   mark(test,testMark,message.startsWith('机构认证通过')?'success':/验证码|待完成|请完成|需完成/.test(message)?'unknown':'failure')}).catch(e=>{if(current!==revision)return;mark(test,testMark,'failure');status.textContent=(e as Error).message}).finally(()=>{pending=false;test.disabled=!access.cst?.credentialStatus().saved||provider.value!=='cstcloud'||dirty})});
 renderDownload();sync();return host;
}
