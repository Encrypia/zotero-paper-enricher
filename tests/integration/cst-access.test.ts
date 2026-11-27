import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {createCstVault} from '../../src/app/adapters/cst-vault.js';
import {createCstBatch,type CstGateway} from '../../src/app/adapters/cst-batch.js';
import {cstPublisher,publisherUrlAllowed,trustedCstIdp,signedPdfExpired} from '../../src/app/adapters/cst-policy.js';
import {cstBinaryRequest,cstImportWithoutIndex,bindCstViewerTitle,cstActorRequest} from '../../src/app/adapters/cst-native.js';
import {createFakeZotero} from './helpers/fake-runtime.js';

const item=(key:string)=>({libraryId:1,itemKey:key});
const cipher={encryptString:(s:string)=>Buffer.from(s).toString('base64'),decryptString:(s:string)=>Buffer.from(s,'base64').toString()};

const flush=async()=>{for(let i=0;i<4;i++)await new Promise(r=>setImmediate(r))};

test('保存凭据后后台每分钟做一次会话检查，结果写入运行时状态',async(t)=>{
 t.mock.timers.enable({apis:['setInterval']});
 const prefs=createMemoryPrefAccess(),vault=createCstVault(prefs,()=>cipher);vault.save('dummy','dummy',true);
 prefs.set('fulltext.institution',JSON.stringify({provider:'cstcloud'}));let checks=0,message='无有效机构会话（后台不会打开登录页）';
 const batch=createCstBatch({prefs,vault,gateway:{attempt:async()=>{throw Error('No downloads')},openVerification(){},dispose(){},testAuthentication:async()=>{checks++;return message}},selected:()=>[],currentCollection:()=>null,list:async()=>[]});
 t.mock.timers.tick(60000);await flush();assert.equal(checks,1);assert.equal(batch.authenticationStatus!().verified,false);
 message='机构认证通过（会话有效）';t.mock.timers.tick(60000);await flush();assert.equal(checks,2);assert.equal(batch.authenticationStatus!().verified,true);
 batch.dispose();t.mock.timers.tick(60000);await flush();assert.equal(checks,2,'停用后不再检查');
});

test('未启用机构通道或未保存自动登录凭据时，后台不发认证请求',async(t)=>{
 t.mock.timers.enable({apis:['setInterval']});const prefs=createMemoryPrefAccess(),vault=createCstVault(prefs,()=>cipher);let calls=0;
 const batch=createCstBatch({prefs,vault,gateway:{attempt:async()=>{throw Error('No download')},openVerification(){},dispose(){},testAuthentication:async()=>{calls++;return'机构认证通过'}},selected:()=>[],currentCollection:()=>null,list:async()=>[]});
 t.mock.timers.tick(120000);await flush();assert.equal(calls,0,'未选择渠道时不检查');
 vault.save('dummy','dummy',true);t.mock.timers.tick(120000);await flush();assert.equal(calls,0,'未启用 CSTCloud 时仍不检查');
 prefs.set('fulltext.institution',JSON.stringify({provider:'cstcloud'}));t.mock.timers.tick(60000);await flush();assert.equal(calls,1);
 batch.dispose();
});
test('更新或清除凭据会撤销旧的认证结论',async()=>{
 const prefs=createMemoryPrefAccess(),vault=createCstVault(prefs,()=>cipher);
 const batch=createCstBatch({prefs,vault,gateway:{attempt:async()=>{throw Error('No download')},openVerification(){},dispose(){},testAuthentication:async()=>'机构认证通过（会话有效）'},selected:()=>[],currentCollection:()=>null,list:async()=>[]});
 vault.save('a','b',true);assert.equal(await batch.testAuthentication(undefined),'机构认证通过（会话有效）');assert.equal(batch.authenticationStatus!().verified,true);
 batch.saveCredential('c','d',true);assert.equal(batch.authenticationStatus!().verified,false);
 batch.clearCredential();assert.equal(batch.authenticationStatus!().message,'未保存');
 batch.dispose();
});
test('CST 密码仅交给本机加密后保存，不存在明文后备路径',()=>{
 const prefs=createMemoryPrefAccess(),vault=createCstVault(prefs,()=>cipher);
 vault.save('test@institution.example','dummy-only',true);
 const data=JSON.stringify([...prefs.values]);assert.ok(!data.includes('dummy-only'));assert.ok(!data.includes('test@institution.example'));
 assert.deepEqual(vault.read(),{account:'test@institution.example',password:'dummy-only',autoLogin:true});assert.equal(vault.status().accountHint,'te***@institution.example');
 const absent=createCstVault(prefs,()=>null);assert.throws(()=>absent.save('a','b',true));assert.throws(()=>absent.read());assert.equal(absent.status().available,false);
 vault.clear();assert.equal(vault.read(),null);
});
test('IdP 和 PDF 下载严格限制 HTTPS 来源，签名过期需重新获取',()=>{
 const p=cstPublisher('10.1016/example')!;assert.equal(p.id,'elsevier');
 assert.equal(trustedCstIdp('https://passport.escience.cn/login'),true);
 for(const u of ['http://passport.escience.cn/','https://passport.escience.cn.evil.example/','https://attacker.example/'])assert.equal(trustedCstIdp(u),false);
 assert.equal(publisherUrlAllowed('https://pdf.sciencedirectassets.com/test.pdf',p),true);
 assert.equal(publisherUrlAllowed('https://evilsciencedirect.com/test.pdf',p),false);
 assert.equal(publisherUrlAllowed('https://password@sciencedirect.com/test.pdf',p),false);
 const u='https://pdf.sciencedirectassets.com/test?X-Amz-Date=20261103T050000Z&X-Amz-Expires=300';
 assert.equal(signedPdfExpired(u,Date.UTC(2026,10,3,5,4)),false);assert.equal(signedPdfExpired(u,Date.UTC(2026,10,3,5,5)),true);
});
test('认证窗口始终保留编号与论文题名，页面跳转不把它改成人机验证标题',()=>{
 const listeners:Array<()=>void>=[],browser={addEventListener:(_name:string,listener:()=>void)=>listeners.push(listener)};
 const viewer={closed:false,focus(){},close(){},document:{title:'',querySelector:()=>browser}};
 bindCstViewerTitle(viewer,27,'Article title');assert.equal(viewer.document.title,'27. Article title — 打开 DOI');
 bindCstViewerTitle(viewer,27,'Article title','下载 PDF');assert.equal(listeners.length,1);
 viewer.document.title='Just a moment';for(const listener of listeners)listener();assert.equal(viewer.document.title,'27. Article title — 下载 PDF');
});
function setup(gateway:CstGateway,prefs=createMemoryPrefAccess()){
 return {prefs,access:createCstBatch({prefs,gateway,vault:createCstVault(prefs,()=>cipher),selected:()=>[item('A')],currentCollection:()=>({libraryId:1,collectionKey:'C'}),list:async()=>[item('A'),item('A'),item('B')]})};
}
test('单字段下载等待弹窗继续；跳过同出版商后本次不再请求，下次任务可重试',async()=>{
 let calls=0,waits=0;const {access}=setup({async providerForItem(){return 'ACS'},async attempt(){calls++;return{status:'paused',label:'A',provider:'ACS',message:'验证码'}},openVerification(){},async waitForVerification(){waits++;return false},dispose(){}});
 const signal=new AbortController().signal;
 await access.ensureFulltext(item('A'),signal,{number:1,total:2},'run1');await access.ensureFulltext(item('B'),signal,{number:2,total:2},'run1');assert.equal(calls,1);assert.equal(waits,1);
 await access.ensureFulltext(item('A'),new AbortController().signal,{number:1,total:2},'run1');assert.equal(calls,2);
});
test('单字段下载完成验证码后自动保存；挂起的页面查询可以即时取消',async()=>{
 let calls=0;const {access}=setup({async attempt(_i,_s,confirmed){calls++;return{status:confirmed?'saved':'paused',label:'A',provider:'Springer Nature',message:''}},openVerification(){},async waitForVerification(){return true},dispose(){}});
 const result=await access.ensureFulltext(item('A'),new AbortController().signal,{number:2,total:5},'run');assert.equal(result.added,true);assert.equal(calls,2);
 const controller=new AbortController(),query=cstActorRequest({sendQuery:async()=>new Promise(()=>{})},'inspect',{},controller.signal);controller.abort();await assert.rejects(query,/已停止/);
});
test('关闭设置仅取消认证测试，不中断补全窗口的下载',async()=>{
 let finish!:(r:Awaited<ReturnType<CstGateway['attempt']>>)=>void;let aborted=false;
 const {access}=setup({async attempt(_i,signal){signal.addEventListener('abort',()=>{aborted=true});return new Promise(r=>{finish=r})},openVerification(){},dispose(){}});
 const run=access.ensureFulltext(item('A'),new AbortController().signal,{number:1,total:1},'run');await new Promise(r=>setImmediate(r));access.cancelAuthenticationTest();assert.equal(aborted,false);finish({status:'saved',provider:'Nature',label:'A',message:''});await run;
});
test('人机验证只暂停当前文献；继续从同一条开始，后续条目不提前请求',async()=>{
 const calls:string[]=[],confirmed:boolean[]=[];let opened=0;
 const {access,prefs}=setup({async attempt(ref,_s,c){calls.push(ref.itemKey);confirmed.push(c);return{status:calls.length===1?'paused':'saved',label:ref.itemKey,provider:'Elsevier',message:'verify'}},openVerification(){opened++},dispose(){}});
 await access.startCurrentCollection();assert.deepEqual(calls,['A']);assert.equal(access.status().phase,'paused');assert.equal(access.status().completed,0);assert.equal(opened,1);
 await access.resume();assert.deepEqual(calls,['A','A','B']);assert.deepEqual(confirmed,[false,true,false]);assert.equal(access.status().saved,2);assert.equal(access.status().phase,'completed');
 assert.ok(!JSON.stringify([...prefs.values]).includes('https://'));
});
test('停止会中断请求，晚到成功结果不推进队列；重开后可从断点继续',async()=>{
 let finish!:(r:Awaited<ReturnType<CstGateway['attempt']>>)=>void;
 const {access,prefs}=setup({attempt:async(_r,s)=>new Promise(resolve=>{finish=resolve;s.addEventListener('abort',()=>finish({status:'saved',label:'A',provider:'test',message:'late'}))}),openVerification(){},dispose(){}});
 const work=access.startItems([item('A'),item('B')]);access.stop();await work;
 assert.equal(access.status().phase,'stopped');assert.equal(access.status().saved,0);assert.equal(access.status().completed,0);
 const calls:string[]=[];const next=setup({async attempt(r){calls.push(r.itemKey);return{status:'existing',label:r.itemKey,provider:'',message:''}},openVerification(){},dispose(){}},prefs).access;
 await next.resume();assert.deepEqual(calls,['A','B']);assert.equal(next.status().existing,2);
});
test('运行中禁止启动另一批；网络故障保留当前断点',async()=>{
 let reject!:(e:Error)=>void;const {access}=setup({attempt:async()=>new Promise((_r,j)=>{reject=j}),openVerification(){},dispose(){}});
 const running=access.startSelected();await assert.rejects(access.startSelected(),/正在运行/);reject(Error('secret-url-never-exposed'));await running;
 assert.equal(access.status().phase,'paused');assert.equal(access.status().pending,1);assert.ok(!access.status().message.includes('secret-url'));
});
test('原生下载使用隔离会话；停止实际 abort XHR，不输出签名 URL',async()=>{
 let attributes:unknown,aborted=false;let request:unknown;
 class Xhr {status=200;response=new Uint8Array([37,80,68,70,45]).buffer;responseURL='https://example.test/';responseType='';timeout=0;onload:(()=>void)|null=null;onerror:(()=>void)|null=null;ontimeout:(()=>void)|null=null;onprogress:((e:{loaded:number;total:number})=>void)|null=null;
 open(){} setOriginAttributes(a:unknown){attributes=a}send(){request=this}abort(){aborted=true}}
 const controller=new AbortController(),running=cstBinaryRequest({XMLHttpRequest:Xhr},'https://example.test/signed?token=dummy',987,controller.signal);
 assert.ok(request);assert.deepEqual(attributes,{userContextId:987});controller.abort();await assert.rejects(running,/已停止/);assert.equal(aborted,true);
});
test('PDF 导入只创建原条目附件并阻止正文索引，原方法在异常后恢复',async()=>{
 const z=createFakeZotero({items:[{key:'A',attachments:[{key:'ATT',contentType:'application/pdf',fileExists:true}]},{key:'B'}]});const parent=z.items.find(i=>i.key==='A')!,attachment=z.items.find(i=>i.key==='ATT')!,other=z.items.find(i=>i.key==='B')!;
 let indexed:number[]=[];let queued=0;
 const native=z as unknown as {Fulltext:{indexItems:(ids:number[]|number)=>Promise<unknown>;queueItem:(i:typeof parent)=>Promise<unknown>};Attachments:{importFromFile:(o:{parentItemID:number})=>Promise<typeof parent>}};
 const full:typeof native.Fulltext=native.Fulltext={indexItems:async(ids)=>{indexed=Array.isArray(ids)?ids:[ids]},queueItem:async(_item)=>{queued++}};const original=full.indexItems;
 native.Attachments.importFromFile=async(o)=>{assert.equal(o.parentItemID,parent.id);await full.indexItems([attachment.id,other.id]);await full.queueItem(attachment);throw Error('import failed')};
 await assert.rejects(cstImportWithoutIndex(z,parent,'dummy.pdf',new AbortController().signal),/import failed/);
 assert.deepEqual(indexed,[other.id]);assert.equal(queued,0);assert.equal(full.indexItems,original);
});
