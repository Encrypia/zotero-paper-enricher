import assert from 'node:assert/strict';import test from 'node:test';
import {automaticPdfDisabled,AUTOMATIC_PDF_DISABLED_MESSAGE} from '../../src/app/adapters/cst-policy.js';
import {createInstitutionAccess} from '../../src/app/adapters/institution-access.js';
import {createZoteroFulltextGateway} from '../../src/app/adapters/fulltext-gateway.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {createFakeZotero} from './helpers/fake-runtime.js';
import type {JobContext} from '../../src/contracts/jobs.js';
// 后续版本按用户要求取消了硬编码停用名单：能自动下载就尝试，失败再转外部浏览器。
const formerPrefixes=['10.1364','10.1103','10.1063','10.1080'];
const ctx={jobId:'pdf-policy',signal:new AbortController().signal} as JobContext;
const ref={libraryId:1,itemKey:'PAPER'};
test('不再硬编码停用名单：四家 DOI 仍会尝试自动下载',()=>{
 for(const prefix of formerPrefixes)assert.equal(automaticPdfDisabled(prefix+'/Example'),false);
 for(const prefix of ['10.1088','10.1007','10.3390','10.1109','10.1117','10.1016'])assert.equal(automaticPdfDisabled(prefix+'/example'),false);
 assert.match(AUTOMATIC_PDF_DISABLED_MESSAGE,/机构|Connector|浏览器/,'保留手动兜底说明');
});
test('补全入口不再直接拒绝四家，交给统一下载与兜底流程',async()=>{
 const z=createFakeZotero({items:[{key:'PAPER',fields:{DOI:'10.1103/example'}}]});
 const access=createInstitutionAccess(createMemoryPrefAccess(),z);
 const shared=await access.ensureFulltext!(ref,ctx,{number:1,total:1});
 assert.notEqual(shared.message,AUTOMATIC_PDF_DISABLED_MESSAGE);
 assert.match(shared.message,/未找到可下载 PDF/);
 const scan=await access.ensureScanFulltext!(ref,ctx,{number:1,total:1});
 assert.notEqual(scan.message,AUTOMATIC_PDF_DISABLED_MESSAGE);
});
test('模块解析器不再按前缀拦截请求',async()=>{
 const z=createFakeZotero({items:[{key:'PAPER',fields:{DOI:'10.1364/example'}}]});let asked=0;
 z.Attachments!.getFileResolvers=async()=>{asked++;return[{pageURL:'https://doi.org/10.1364/example',accessMethod:'doi'}]};
 const gateway=createZoteroFulltextGateway(z);const resolvers=await gateway.getFileResolvers(ref,['doi'],true);
 assert.equal(resolvers.length,1);assert.equal(asked,1);
});
test('已有本地 PDF 仍然优先复用，不重复下载',async()=>{
 const z=createFakeZotero({items:[{key:'PAPER',fields:{DOI:'10.1103/example'},attachments:[{key:'PDF',contentType:'application/pdf',fileExists:true}]}]});
 const access=createInstitutionAccess(createMemoryPrefAccess(),z);
 assert.equal((await access.ensureFulltext!(ref,ctx,{number:1,total:1})).ok,true);
});
