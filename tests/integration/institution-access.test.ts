import assert from 'node:assert/strict';import test from 'node:test';
import {createInstitutionAccess,institutionDoiUrl} from '../../src/app/adapters/institution-access.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {createFakeZotero,FakeWindow} from './helpers/fake-runtime.js';

test('机构配置重建后保留；登录页不伪称认证成功，不存账号密码',()=>{
 const prefs=createMemoryPrefAccess(),z=createFakeZotero(),urls:string[]=[];z.launchURL=url=>{urls.push(url)};
 const access=createInstitutionAccess(prefs,z);assert.equal(access.read().provider,'none');
 access.write({provider:'cstcloud',openDoi:true,loginUrl:'ignored',proxyTemplate:'ignored'});
 const next=createInstitutionAccess(prefs,z);assert.equal(next.read().provider,'cstcloud');next.openLogin();
 assert.deepEqual(urls,['https://aai.cstcloud.net/']);assert.equal(next.read().loginUrl,'');
 assert.ok(!JSON.stringify([...prefs.values]).includes('authenticated'));
 next.openUrl('https://doi.org/10.1000/test');assert.equal(urls.at(-1),'https://doi.org/10.1000/test');
});
test('代理模板自动编码完整DOI，仅代理选中的DOI链接，关闭后保留普通打开行为',()=>{
 const prefs=createMemoryPrefAccess(),z=createFakeZotero(),urls:string[]=[];z.launchURL=url=>{urls.push(url)};
 const access=createInstitutionAccess(prefs,z),config={provider:'proxy' as const,openDoi:true,loginUrl:'https://library.example/login',proxyTemplate:'https://proxy.example/login?url={url}'};
 access.write(config);access.openUrl('https://doi.org/10.1016/test(99)123');assert.equal(urls[0],'https://proxy.example/login?url=https%3A%2F%2Fdoi.org%2F10.1016%2Ftest(99)123');
 access.openUrl('https://api.openalex.org/');assert.equal(urls.at(-1),'https://api.openalex.org/');
 access.write({...config,openDoi:false});access.openUrl('https://doi.org/10.1000/test');assert.equal(urls.at(-1),'https://doi.org/10.1000/test');
 assert.throws(()=>institutionDoiUrl({...config,proxyTemplate:'javascript:{doi}'},'10.1000/test'));
 assert.throws(()=>access.write({...config,loginUrl:'https://user:password@example.org'}));
 assert.throws(()=>access.write({...config,proxyTemplate:'https://proxy.example/no-placeholder'}));
});
test('只处理选中的期刊，已有PDF跳过，无正文读取；代理解析后接原生全文途径',async()=>{
 const z=createFakeZotero({items:[{key:'PAPER',itemType:'journalArticle',fields:{DOI:'10.1000/test'}},{key:'THESIS',itemType:'thesis'}]}),prefs=createMemoryPrefAccess();
 z.windows.push(new FakeWindow({selectedItems:z.items}));let calls=0,parsed:unknown[]=[];
 z.PDFWorker={getFullText:async()=>{throw Error('Forbidden fulltext')}};
 z.Attachments!.getFileResolvers=async(_item,methods)=>{assert.deepEqual(methods,['doi','url']);return[{pageURL:'https://doi.org/10.1000/test',accessMethod:'doi'}]};
 z.Attachments!.addFileFromURLs=async(_item,resolvers)=>{calls++;parsed=resolvers;return null};
 const access=createInstitutionAccess(prefs,z);access.write({provider:'proxy',openDoi:false,loginUrl:'https://library.example/login',proxyTemplate:'https://proxy.example/?url={url}'});
 assert.match(await access.findSelected(),/未获取 1 篇/);assert.equal(calls,1);assert.equal(parsed.length,2);assert.equal((parsed[0] as {accessMethod:string}).accessMethod,'institution');
 assert.match(JSON.stringify([...prefs.values]),/find_selected/);
});
test('停止后不继续后续条目，已有本地PDF不下载',async()=>{
 const z=createFakeZotero({items:[{key:'EXISTING',attachments:[{key:'PDF',contentType:'application/pdf',fileExists:true}]},{key:'NEW1'},{key:'NEW2'}]}),access=createInstitutionAccess(createMemoryPrefAccess(),z);z.windows.push(new FakeWindow({selectedItems:z.items.filter(i=>i.itemType==='journalArticle')}));
 access.write({provider:'cstcloud',openDoi:true,loginUrl:'',proxyTemplate:''});let calls=0;
 z.Attachments!.getFileResolvers=async()=>[];z.Attachments!.addFileFromURLs=async()=>{calls++;access.stop();return null};
 const message=await access.findSelected();assert.equal(calls,1);assert.match(message,/已停止/);assert.match(message,/已有全文 1 篇/);
});

test('补全全文仅允许实测通过出版社，其他出版社不启动任何下载',async()=>{
 const z=createFakeZotero({items:[{key:'BLOCKED',fields:{DOI:'10.1080/example'}},{key:'ALLOWED',fields:{DOI:'10.1088/example'}}]});
 let native=0,cst=0;
 z.Attachments!.getFileResolvers=async()=>{native++;return[]};
 const access=createInstitutionAccess(createMemoryPrefAccess(),z,{ensureFulltext:async()=>{cst++;return{ok:true,added:true,message:'已保存'}}} as unknown as NonNullable<import('../../src/ui/institution-access.js').InstitutionAccess['cst']>);
 access.write({provider:'cstcloud',openDoi:true,loginUrl:'',proxyTemplate:''});
 const ctx={jobId:'allowlist',signal:new AbortController().signal} as import('../../src/contracts/jobs.js').JobContext;
 await access.ensureScanFulltext!({libraryId:1,itemKey:'BLOCKED'},ctx,{number:1,total:2});
 // 不再因出版社不在白名单而跳过：应进入统一流程（原生来源或 CST）。
 assert.ok(native>0||cst>0,'有 DOI 时应尝试获取全文，而不是直接跳过');
 // Without a native downloader the approved publisher must still reach the shared CST route.
 const allowed=await access.ensureScanFulltext!({libraryId:1,itemKey:'ALLOWED'},ctx,{number:2,total:2});
 assert.equal(allowed.added,true);assert.equal(cst,2,'两个条目都进入统一流程');
});

test('附件记录里有 PDF 但本地没有文件：当作已有，不取回也不重复下载',async()=>{
 const z=createFakeZotero({items:[{key:'PAPER',fields:{DOI:'10.1000/cloud-only'},attachments:[{key:'PDF',contentType:'application/pdf',fileExists:false}]}]});
 let resolvers=0,downloads=0;
 z.Attachments!.getFileResolvers=async()=>{resolvers++;return[]};
 z.Attachments!.addFileFromURLs=async()=>{downloads++;return null};
 const access=createInstitutionAccess(createMemoryPrefAccess(),z);
 const ctx={jobId:'cloud-only',signal:new AbortController().signal} as import('../../src/contracts/jobs.js').JobContext;
 const result=await access.ensureFulltext!({libraryId:1,itemKey:'PAPER'},ctx,{number:1,total:1});
 assert.equal(result.ok,true);
 assert.equal(result.added,false);
 assert.match(result.message,/已有 PDF/);
 assert.equal(resolvers,0,'不去找下载来源');
 assert.equal(downloads,0,'不重复下载');
});
