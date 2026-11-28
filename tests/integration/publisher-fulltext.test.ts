import assert from 'node:assert/strict';
import test from 'node:test';
import {mdpiPdfUrl,mdpiFileResolver,frontiersRetryHooks} from '../../src/app/adapters/publisher-file-resolvers.js';
import {findNativePdf} from '../../src/app/adapters/cst-native.js';
import {createInstitutionAccess} from '../../src/app/adapters/institution-access.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {createFakeZotero} from './helpers/fake-runtime.js';
import type {RuntimeMainWindow} from '../../src/app/runtime.js';

test('MDPI 只接受 canonical HTTPS 文章路径，不接受外站、账号、PDF或其他页面',()=>{
 assert.equal(mdpiPdfUrl('https://www.mdpi.com/1420-3049/29/12/2811/'),'https://www.mdpi.com/1420-3049/29/12/2811/pdf');
 for(const url of ['http://www.mdpi.com/1420-3049/29/12/2811','https://www.mdpi.com.evil.test/1420-3049/29/12/2811','https://user@www.mdpi.com/1420-3049/29/12/2811','https://www.mdpi.com/login','https://www.mdpi.com/1420-3049/29/12/2811/pdf'])assert.equal(mdpiPdfUrl(url),null);
});

test('MDPI 通过当前 DOI 重定向求 PDF，不信任条目中另一个文章 URL',async()=>{
 const z=createFakeZotero();let requests=0;
 z.HTTP!.request=async(method,url)=>{requests++;assert.equal(method,'GET');assert.equal(url,'https://doi.org/10.3390/bios14020084');return{status:200,responseURL:'https://www.mdpi.com/2079-6374/14/2/84'}};
 assert.deepEqual(await mdpiFileResolver(z,'10.3390/bios14020084',new AbortController().signal)!(),[{url:'https://www.mdpi.com/2079-6374/14/2/84/pdf',accessMethod:'publisher-mdpi'}]);
 assert.equal(mdpiFileResolver(z,'10.1021/example',new AbortController().signal),null);assert.equal(requests,1);
});

test('MDPI 403、非文章跳转和取消不生成 PDF 候选',async()=>{
 const z=createFakeZotero(),abort=new AbortController();
 for(const response of [{status:403,responseURL:'https://www.mdpi.com/2079-6374/14/2/84'},{status:200,responseURL:'https://elsewhere.test/2079-6374/14/2/84'}]){
  z.HTTP!.request=async()=>response;assert.deepEqual(await mdpiFileResolver(z,'10.3390/bios14020084',abort.signal)!(),[]);
 }
 abort.abort();await assert.rejects(mdpiFileResolver(z,'10.3390/bios14020084',abort.signal)!(),/已停止/);
});

test('Frontiers 5xx 全篇只额外重试一次，下一请求等待后再发出',async()=>{
 let waits=0;const hooks=frontiersRetryHooks(new AbortController().signal,async(ms)=>{assert.equal(ms,1000);waits++});
 await hooks.onBeforeRequest('https://www.frontiersin.org/articles/example');
 assert.equal(hooks.onRequestError({xmlhttp:{status:503}}),true);assert.equal(waits,0);
 await hooks.onBeforeRequest('https://www.frontiersin.org/articles/example');assert.equal(waits,1);
 assert.equal(hooks.onRequestError({status:502}),false);
 await hooks.onBeforeRequest('https://www.frontiersin.org/other');assert.equal(hooks.onRequestError({status:500}),false);
});

test('Frontiers 不重试拒绝访问、限流、验证HTML与其他出版商错误',async()=>{
 const hooks=frontiersRetryHooks(new AbortController().signal);
 await hooks.onBeforeRequest('https://doi.org/10.3389/example');assert.equal(hooks.onRequestError({status:503}),false);
 await hooks.onBeforeRequest('https://www.frontiersin.org/articles/example');
 for(const status of [200,202,401,403,404,429])assert.equal(hooks.onRequestError({status}),false);
 assert.equal(hooks.onRequestError(Error('unclassified')),false);
 assert.equal(hooks.onRequestError({status:403,message:'Request timed out'}),false);
 assert.equal(hooks.onRequestError({name:'Error',message:'Request timed out after 45000 ms'}),true);
});

test('Frontiers 网络错误可重试；取消回退等待后禁止后续请求',async()=>{
 const abort=new AbortController(),hooks=frontiersRetryHooks(abort.signal,async()=>{abort.abort()});
 await hooks.onBeforeRequest('https://public-pages-files.frontiersin.org/pdf');assert.equal(hooks.onRequestError({status:0}),true);
 await assert.rejects(hooks.onBeforeRequest('https://public-pages-files.frontiersin.org/pdf'),/已停止/);
 assert.equal(hooks.onRequestError({status:500}),false);
});

function nativeFixture(header='%PDF-'){
 const z=createFakeZotero({items:[{key:'PARENT',fields:{DOI:'10.3390/bios14020084'}}]}),parent=z.items[0]!;
 let imports=0,cleanup=0,downloads=0;const paths:string[]=[];
 const native=z as unknown as {Fulltext:unknown;getTempDirectory:()=>{path:string}};
 native.getTempDirectory=()=>({path:'/tmp'});
 native.Fulltext={indexItems:async()=>{throw Error('正文索引禁止')},queueItem:async()=>{throw Error('正文索引禁止')}};
 z.HTTP!.request=async()=>({status:200,responseURL:'https://www.mdpi.com/2079-6374/14/2/84'});
 z.getMainWindow=()=>({PathUtils:{join:(...p:string[])=>p.join('/')},IOUtils:{read:async(_p:string,o:{maxBytes:number})=>{assert.equal(o.maxBytes,5);return new TextEncoder().encode(header)},remove:async()=>{cleanup++}}} as unknown as RuntimeMainWindow);
 z.Attachments!.getFileResolvers=async()=>[];
 const attachments=z.Attachments as unknown as {downloadFirstAvailableFile:(r:unknown[],p:string,o:unknown)=>Promise<unknown>;importFromFile:(o:{file:string;parentItemID:number})=>Promise<unknown>};
 attachments.downloadFirstAvailableFile=async(resolvers,path)=>{downloads++;paths.push(path);assert.deepEqual(await (resolvers[0] as ()=>Promise<unknown[]>)(),[{url:'https://www.mdpi.com/2079-6374/14/2/84/pdf',accessMethod:'publisher-mdpi'}]);return{url:'https://www.mdpi.com/2079-6374/14/2/84/pdf'}};
 attachments.importFromFile=async o=>{assert.equal(o.parentItemID,parent.id);assert.equal(o.file,paths[0]);imports++;return parent};
 return{z,parent,attachments,stats:()=>({imports,cleanup,downloads})};
}

test('MDPI 接入真实调用链：原生下载、文件头校验、原条目保存、清理临时文件',async()=>{
 const f=nativeFixture();assert.equal(await findNativePdf(f.z,f.parent,new AbortController().signal),true);assert.deepEqual(f.stats(),{imports:1,cleanup:1,downloads:1});
});

test('原生下载得到 HTML 或父条目 DOI 已改变时不导入，仍清理暂存',async()=>{
 const html=nativeFixture('<html');assert.equal(await findNativePdf(html.z,html.parent,new AbortController().signal),false);assert.equal(html.stats().imports,0);assert.equal(html.stats().cleanup,1);
 const changed=nativeFixture(),original=changed.attachments.downloadFirstAvailableFile;
 changed.attachments.downloadFirstAvailableFile=async(...args)=>{const result=await original(...args);changed.parent.setField('DOI','10.3390/other');return result};
 assert.equal(await findNativePdf(changed.z,changed.parent,new AbortController().signal),false);assert.equal(changed.stats().imports,0);assert.equal(changed.stats().cleanup,1);
});

test('已有 PDF 或已取消时不调用原生下载',async()=>{
 const z=createFakeZotero({items:[{key:'EXISTING',attachments:[{key:'PDF',contentType:'application/pdf',fileExists:true}]}]});
 (z.Attachments as unknown as {downloadFirstAvailableFile:()=>Promise<unknown>}).downloadFirstAvailableFile=async()=>{throw Error('不应下载')};
 assert.equal(await findNativePdf(z,z.items[0]!,new AbortController().signal),false);
 const f=nativeFixture(),abort=new AbortController();abort.abort();await assert.rejects(findNativePdf(f.z,f.parent,abort.signal),/已停止/);assert.equal(f.stats().downloads,0);
});

test('补全不再下载；右键「查找全文」对 Frontiers 与其他出版社走同一流程',async()=>{
 const z=createFakeZotero({items:[{key:'FRONT',fields:{DOI:'10.3389/fchem.2021.801355'}},{key:'OTHER',fields:{DOI:'10.1002/example'}}]});let calls=0;
 const access=createInstitutionAccess(createMemoryPrefAccess(),z,{ensureFulltext:async()=>{calls++;return{ok:true,added:true,message:'已保存'}}} as unknown as NonNullable<import('../../src/ui/institution-access.js').InstitutionAccess['cst']>);
 access.write({provider:'cstcloud',openDoi:true,loginUrl:'',proxyTemplate:''});
 const ctx={signal:new AbortController().signal} as import('../../src/contracts/jobs.js').JobContext;
 assert.equal('ensureScanFulltext' in access,false,'补全窗口只做本地检测，不持有下载入口');
 assert.equal((await access.ensureFulltext!({libraryId:1,itemKey:'FRONT'},ctx,{number:1,total:2})).added,true);
 assert.equal((await access.ensureFulltext!({libraryId:1,itemKey:'OTHER'},ctx,{number:2,total:2})).added,true,'其他出版社也走同一流程，失败由外部浏览器兜底');assert.equal(calls,2);
});
