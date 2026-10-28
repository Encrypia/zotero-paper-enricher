import assert from 'node:assert/strict';
import { it } from 'node:test';
import { validateSourceKey } from '../../src/app/source-key-validation.js';
import { createSourceCredentialManager } from '../../src/app/source-credentials.js';
import { createZoteroHttpClient } from '../../src/app/adapters/http-client.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { createMockSettingsStore } from '../../src/contracts/mocks/services.js';
import type { HttpClient, HttpRequestOptions } from '../../src/contracts/http.js';
function fake(status:number,body:unknown,headers:Record<string,string>={}) {
  const calls:Array<{url:string;options?:HttpRequestOptions}>=[];
  const client:HttpClient & {calls:typeof calls}={calls,request:async(url,options)=>{calls.push({url,options});return{status,url,body:typeof body==='string'?body:JSON.stringify(body),headers};},getJson:async<T>(url:string,options?:HttpRequestOptions)=>({data:body as T,response:await client.request(url,options)})};
  return client;
}

it('学术接口429在同一任务跨模块停用：其他来源继续，新任务可再试',async()=>{
 const urls:string[]=[];const zotero=createFakeZotero({http:async(_method,url)=>{urls.push(url);return{status:urls.length===1?429:200,responseText:'{}'}}});
 const http=createZoteroHttpClient(zotero),first=new AbortController();
 assert.equal((await http.request('https://api.crossref.org/works/a',{signal:first.signal})).status,429);
 assert.equal((await http.request('https://api.crossref.org/works?query.bibliographic=b',{signal:first.signal})).status,429);assert.equal(urls.length,1);
 assert.equal((await http.request('https://api.openalex.org/works/a',{signal:first.signal})).status,200);assert.equal(urls.length,2);
 assert.equal((await http.request('https://api.crossref.org/works/c',{signal:new AbortController().signal})).status,200);assert.equal(urls.length,3);
});
it('共享学术限流保护不改变AI及无任务信号请求的重试行为',async()=>{
 let calls=0;const http=createZoteroHttpClient(createFakeZotero({http:async()=>({status:++calls%2?429:200,responseText:'{}'})}));const signal=new AbortController().signal;
 assert.equal((await http.request('https://api.openai.com/v1/responses',{signal})).status,429);assert.equal((await http.request('https://api.openai.com/v1/responses',{signal})).status,200);
 assert.equal((await http.request('https://api.crossref.org/works/a')).status,429);assert.equal((await http.request('https://api.crossref.org/works/a')).status,200);assert.equal(calls,4);
});
for(const [provider,body,headers,header]of [
  ['openalex',{rate_limit:{remaining:100}},{},'Authorization'],
  ['semantic_scholar',{paperId:'example'},{},'x-api-key'],
  ['crossref',{status:'ok'},{'X-API-Pool':'plus'},'Crossref-Plus-API-Token'],
] as const)it(`${provider}：有效响应，Key仅发送到对应站点请求头`,async()=>{
  const http=fake(200,body,headers);const result=await validateSourceKey(http,provider,'synthetic-key');
  assert.equal(result.status,'valid');assert.equal(http.calls.length,1);
  assert.equal(http.calls[0]!.url.includes('synthetic-key'),false);
  assert.ok(http.calls[0]!.options?.headers?.[header]?.includes('synthetic-key'));
  assert.equal(JSON.stringify(result).includes('synthetic-key'),false);
});
for(const [status,body,expected]of [
  [401,{error:'Invalid key'},'invalid'],
  [403,{code:'key_not_activated'},'invalid'],
  [403,'<html>CAPTCHA</html>','unavailable'],
  [429,{error:'rate limit'},'unavailable'],
  [500,{error:'server error'},'unavailable'],
  [200,'<html>CAPTCHA</html>','unavailable'],
] as const)it(`HTTP ${status}：${expected}分类`,async()=>{
  const result=await validateSourceKey(fake(status,body),'openalex','synthetic-key');assert.equal(result.status,expected);
  assert.equal(JSON.stringify(result).includes('synthetic-key'),false);
});
it('匿名Crossref成功不能证明Plus身份；Semantic Scholar异常JSON不通过',async()=>{
  assert.equal((await validateSourceKey(fake(200,{status:'ok'},{'x-api-pool':'public'}),'crossref','synthetic')).status,'unavailable');
  assert.equal((await validateSourceKey(fake(200,{}),'semantic_scholar','synthetic')).status,'unavailable');
});
it('网络异常不泄露包含Key的异常原文',async()=>{
  const http={request:async()=>{throw Error('synthetic-secret');}} as unknown as HttpClient;
  const result=await validateSourceKey(http,'openalex','synthetic-secret');assert.equal(result.status,'unavailable');assert.equal(JSON.stringify(result).includes('synthetic-secret'),false);
});
it('Zotero HTTP保留x-api-pool供Plus验证',async()=>{
  const zotero=createFakeZotero({http:async()=>({status:200,body:{status:'ok'},headers:{'X-API-Pool':'plus'}})});
  assert.equal((await validateSourceKey(createZoteroHttpClient(zotero),'crossref','synthetic')).status,'valid');
});
it('取消信号真正中止在途请求，而不是只让调用方停止等待',async()=>{
  let cancelled=0;
  const zotero=createFakeZotero({http:(_method,_url,options)=>{
    const receiver=(options as {cancellerReceiver?:(cancel:()=>void)=>void}).cancellerReceiver;
    receiver?.(()=>{cancelled+=1;});
    // 永不结束：模拟一个卡住的远端请求
    return new Promise(()=>{});
  }});
  const client=createZoteroHttpClient(zotero);
  const controller=new AbortController();
  const pending=client.request('https://example.invalid/slow',{signal:controller.signal});
  await new Promise(resolve=>setTimeout(resolve,0));
  controller.abort();
  await assert.rejects(pending,(error:Error)=>error.name==='TaskCancelledError');
  assert.equal(cancelled,1);
});
it('请求已取消后才拿到取消句柄，也要补一次中止',async()=>{
  let cancelled=0;
  const zotero=createFakeZotero({http:async(_method,_url,options)=>{
    const receiver=(options as {cancellerReceiver?:(cancel:()=>void)=>void}).cancellerReceiver;
    await new Promise(resolve=>setTimeout(resolve,5));
    receiver?.(()=>{cancelled+=1;});
    return new Promise<never>(()=>{});
  }});
  const client=createZoteroHttpClient(zotero);
  const controller=new AbortController();
  const pending=client.request('https://example.invalid/slow',{signal:controller.signal});
  controller.abort();
  await assert.rejects(pending,(error:Error)=>error.name==='TaskCancelledError');
  await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(cancelled,1);
});
it('使用已安全保存的凭据验证，无密钥不发请求',async()=>{
  const values=new Map<string,string>();const http=fake(200,{rate_limit:{}});
  const manager=createSourceCredentialManager({backend:'file',resolve:async id=>values.get(id)??null,store:async(id,v)=>{values.set(id,v);},remove:async id=>{values.delete(id);},list:async()=>[...values.keys()]},createMockSettingsStore(),http);
  assert.equal((await manager.validate('openalex')).status,'invalid');assert.equal(http.calls.length,0);
  await manager.save('openalex',' synthetic ');assert.equal((await manager.validate('openalex')).status,'valid');assert.equal(http.calls[0]!.options?.headers?.Authorization,'Bearer synthetic');
});
