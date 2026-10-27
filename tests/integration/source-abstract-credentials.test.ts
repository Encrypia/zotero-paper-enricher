import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createSourceCredentialManager, withSourceCredentials } from '../../src/app/source-credentials.js';
import type { CredentialStore } from '../../src/app/adapters/credentials.js';
import { createAbstractService } from '../../src/modules/abstract/index.js';
import { createMockSettingsStore, createMockJobContext, fixtureIdentity } from '../../src/contracts/mocks/index.js';
import { buildDefaultModuleSettings } from '../../src/ui/settings-state.js';
import { createFakeHttp, jsonResponse, LONG_ABSTRACT, invertedIndex, FAST_RETRY } from '../modules/abstract/helpers.js';
const ids=['openalex','semantic_scholar','crossref'] as const;
function setup(id:typeof ids[number],withKey:boolean) {
  const secrets=new Map<string,string>();
  const store:CredentialStore={backend:'file',resolve:async ref=>secrets.get(ref)??null,store:async(ref,v)=>{secrets.set(ref,v);},remove:async ref=>{secrets.delete(ref);},list:async()=>[...secrets.keys()]};
  const config=buildDefaultModuleSettings('abstract','2026-10-27T00:00:00Z');
  config.fields.find(f=>f.field==='abstract')!.providers.forEach(p=>{p.enabled=p.id===id;});
  const settings=createMockSettingsStore([config]);const manager=createSourceCredentialManager(store,settings);
  if(withKey)secrets.set(`pe-source.${id}`,`synthetic-${id}`);
  for(const other of ids)if(other!==id)secrets.set(`pe-source.${other}`,`other-${other}`);
  const doi='10.3390/bios12070457';
  const fake=createFakeHttp((url)=>jsonResponse(id==='openalex'?{doi:`https://doi.org/${doi}`,abstract_inverted_index:invertedIndex()}:id==='crossref'?{message:{DOI:doi,abstract:LONG_ABSTRACT}}:{externalIds:{DOI:doi},abstract:LONG_ABSTRACT},url));
  const service=createAbstractService({settings:withSourceCredentials(settings,manager),http:fake.http,resolveCredential:ref=>store.resolve(ref),retry:FAST_RETRY});
  return {secrets,settings,manager,fake,service,identity:fixtureIdentity({doi})};
}
for(const id of ids)for(const withKey of [false,true])it(`${id}摘要：${withKey?'使用对应安全Key':'无Key匿名'}，不混用其他来源`,async()=>{
  const t=setup(id,withKey);const result=await t.service.findAbstract(t.identity,createMockJobContext(),{currentAbstract:''});
  assert.equal(result.status,'success');assert.equal(result.value?.provenance.provider,id);assert.equal(t.fake.requests.length,1);
  const req=t.fake.requests[0]!;const headers=req.options?.headers??{};
  const auth=Object.entries(headers).filter(([name])=>['Authorization','x-api-key','Crossref-Plus-API-Token'].includes(name));
  assert.equal(auth.length,withKey?1:0);if(withKey)assert.ok(auth[0]![1].includes(`synthetic-${id}`));
  assert.equal(req.url.includes('synthetic-'),false);assert.equal(JSON.stringify(result).includes('synthetic-'),false);
  assert.equal(JSON.stringify(await t.settings.readModule('abstract')).includes('synthetic-'),false);
});
it('无需重启：保存、替换、清除Key后下一次摘要请求立即更新，机构配置保持不变',async()=>{
  const t=setup('openalex',false);const before=(await t.settings.readModule('abstract'))!.fields.find(f=>f.field==='affiliation');
  await t.manager.save('openalex','synthetic-first');await t.service.findAbstract(t.identity,createMockJobContext(),{currentAbstract:''});
  await t.manager.save('openalex','synthetic-second');await t.service.findAbstract(t.identity,createMockJobContext(),{currentAbstract:''});
  await t.manager.clear('openalex');await t.service.findAbstract(t.identity,createMockJobContext(),{currentAbstract:''});
  assert.deepEqual(t.fake.requests.map(r=>r.options?.headers?.Authorization),['Bearer synthetic-first','Bearer synthetic-second',undefined]);
  assert.deepEqual((await t.settings.readModule('abstract'))!.fields.find(f=>f.field==='affiliation'),before);
});
it('无保存配置或来源列表为空时，默认摘要来源仍注入Key',async()=>{
  const t=setup('openalex',true);await t.settings.resetModule('abstract');
  let wrapped=await withSourceCredentials(t.settings,t.manager).readModule('abstract');
  assert.equal(wrapped!.fields.find(f=>f.field==='abstract')!.providers.find(p=>p.id==='openalex')!.credentialRef,'pe-source.openalex');
  const config=buildDefaultModuleSettings('abstract','2026-10-27T00:00:00Z');config.fields.find(f=>f.field==='abstract')!.providers=[];await t.settings.writeModule(config);
  wrapped=await withSourceCredentials(t.settings,t.manager).readModule('abstract');assert.equal(wrapped!.fields.find(f=>f.field==='abstract')!.providers.find(p=>p.id==='openalex')!.credentialRef,'pe-source.openalex');
});
it('已有摘要不请求；认证失败不匿名重试，错误中不回显Key',async()=>{
  const t=setup('openalex',true);await t.service.findAbstract(t.identity,createMockJobContext(),{currentAbstract:LONG_ABSTRACT});assert.equal(t.fake.requests.length,0);
  const fake=createFakeHttp(url=>jsonResponse({message:'invalid synthetic-openalex'},url,401));
  const service=createAbstractService({settings:withSourceCredentials(t.settings,t.manager),http:fake.http,resolveCredential:async ref=>t.secrets.get(ref)??null,retry:FAST_RETRY});
  const result=await service.findAbstract(t.identity,createMockJobContext(),{currentAbstract:''});assert.equal(fake.requests.length,1);assert.equal(JSON.stringify(result).includes('synthetic-openalex'),false);assert.equal(result.attempts[0]!.status,'failed');
});
