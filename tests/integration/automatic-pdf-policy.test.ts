import assert from 'node:assert/strict';import test from 'node:test';
import {automaticPdfDisabled,AUTOMATIC_PDF_DISABLED_MESSAGE} from '../../src/app/adapters/cst-policy.js';
import {createInstitutionAccess} from '../../src/app/adapters/institution-access.js';
import {createCstNativeGateway} from '../../src/app/adapters/cst-native.js';
import {createCstVault} from '../../src/app/adapters/cst-vault.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {createZoteroFulltextGateway} from '../../src/app/adapters/fulltext-gateway.js';
import {createFakeZotero} from './helpers/fake-runtime.js';
import type {JobContext} from '../../src/contracts/jobs.js';
const prefixes=['10.1364','10.1103','10.1063','10.1080'];
const ctx={jobId:'disabled-pdf',signal:new AbortController().signal} as JobContext;
const ref={libraryId:1,itemKey:'PAPER'};
test('用户禁用四家支持DOI与URL形式，其他已通过来源保持开放',()=>{
 for(const prefix of prefixes){assert.equal(automaticPdfDisabled(prefix+'/Example'),true);assert.equal(automaticPdfDisabled('https://doi.org/'+prefix+'/Example'),true)}
 for(const prefix of ['10.1088','10.1007','10.3390','10.1109','10.1117','10.1016'])assert.equal(automaticPdfDisabled(prefix+'/example'),false);
});
test('四家在共用全文下载与补全入口均不启动下载请求',async()=>{
 for(const prefix of prefixes){
  const z=createFakeZotero({items:[{key:'PAPER',fields:{DOI:prefix+'/example'}}]});let calls=0;
  z.Attachments!.getFileResolvers=async()=>{calls++;throw Error('不应查找下载来源')};
  const cst={ensureFulltext:async()=>{calls++;throw Error('不应打开机构验证')}} as unknown as NonNullable<import('../../src/ui/institution-access.js').InstitutionAccess['cst']>;
  const access=createInstitutionAccess(createMemoryPrefAccess(),z,cst);
  const shared=await access.ensureFulltext!(ref,ctx,{number:1,total:1}),scan=await access.ensureScanFulltext!(ref,ctx,{number:1,total:1});
  assert.equal(shared.added,false);assert.equal(scan.added,false);assert.equal(shared.message,AUTOMATIC_PDF_DISABLED_MESSAGE);assert.equal(calls,0);
 }
});
test('直接CST入口与模块解析器同样跳过四家，不打开页面或发请求',async()=>{
 for(const prefix of prefixes){
  const z=createFakeZotero({items:[{key:'PAPER',fields:{DOI:prefix+'/example'}}]}),prefs=createMemoryPrefAccess();
  z.getMainWindow=()=>{throw Error('不应打开认证页面')};
  z.Attachments!.getFileResolvers=async()=>{throw Error('不应发出请求')};z.Attachments!.addFileFromURLs=async()=>{throw Error('不应下载')};
  const cst=createCstNativeGateway(z,createCstVault(prefs,()=>null));const result=await cst.attempt(ref,ctx.signal,false,{number:1,total:1});assert.equal(result.status,'skipped');assert.equal(result.message,AUTOMATIC_PDF_DISABLED_MESSAGE);
  const gateway=createZoteroFulltextGateway(z);assert.deepEqual(await gateway.getFileResolvers(ref,['doi'],true),[]);assert.equal(await gateway.addFileFromURLs(ref,[],{onBeforeRequest(){},onAccessMethodStart(){}}),null);
 }
});
test('四家原有PDF保留可用，不读取正文或删除附件',async()=>{
 const z=createFakeZotero({items:[{key:'PAPER',fields:{DOI:'10.1103/example'},attachments:[{key:'PDF',contentType:'application/pdf',fileExists:true}]}]});
 z.PDFWorker={getFullText:async()=>{throw Error('禁止正文读取')}};
 const access=createInstitutionAccess(createMemoryPrefAccess(),z);assert.equal((await access.ensureFulltext!(ref,ctx,{number:1,total:1})).ok,true);
 assert.equal((await createZoteroFulltextGateway(z).listLocalAttachments(ref)).length,1);assert.equal(z.items.length,2);
});
