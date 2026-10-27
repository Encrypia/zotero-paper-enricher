import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createCredentialStore } from '../../src/app/adapters/credentials.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { buildDefaultModuleSettings } from '../../src/ui/settings-state.js';
import { createSourceCredentialManager,withSourceCredentials } from '../../src/app/source-credentials.js';
import { createMockSettingsStore } from '../../src/contracts/mocks/services.js';
import type { CredentialStore } from '../../src/app/adapters/credentials.js';
const ids=['openalex','crossref'] as const;
const doi='10.1234/affiliation-key';
function response(id:string) {
 return id==='openalex'?{doi:`https://doi.org/${doi}`,authorships:[{institutions:[{display_name:'Example University',country_code:'US'}]}]}:{message:{DOI:doi,author:[{affiliation:[{name:'Example University, Cambridge, MA, United States'}]}]}};
}
for(const id of ids)for(const withKey of [true,false])it(`实际composition国家机构：${id}${withKey?'携Key':'匿名'}，可持久化，不读取全文`,async()=>{
 const zotero=createFakeZotero({items:[{key:'AFFKEY',fields:{title:'Affiliation key test',DOI:doi}}],http:async()=>({status:200,body:response(id)})});
 const credentials=createCredentialStore({zotero});
 if(withKey)await credentials.store(`pe-source.${id}`,`synthetic-${id}`);
 await credentials.store(`pe-source.${id==='openalex'?'crossref':'openalex'}`,'other-source-secret');
 await credentials.store('pe-ai.deepseek','ai-secret');
 const app=createPaperEnricherApp({zotero,disabledModules:['agent']});await app.start();
 try {
  const config=buildDefaultModuleSettings('affiliation','2026-10-27T00:00:00Z');
  config.fields.find(f=>f.field==='affiliation')!.providers.forEach(p=>{p.enabled=p.id===id;});await app.services.settings.writeModule(config);
  const ctx=app.createJobContext(`affiliation-${id}-${withKey}`,new AbortController().signal);const ref={libraryId:1,itemKey:'AFFKEY'};
  const identity=(await app.services.identity.resolve(ref,ctx)).value!;
  const found=await app.services.affiliation.findAffiliation(identity,ctx);assert.equal(found.status,'success');assert.deepEqual(found.value?.countries,['US']);assert.ok(found.value!.institutions.length);
  assert.equal(zotero.httpCalls.length,1);const call=zotero.httpCalls[0]!;
  const headers=call.options?.headers??{};const auth=Object.entries(headers).filter(([key])=>['Authorization','x-api-key','Crossref-Plus-API-Token'].includes(key));
  assert.equal(auth.length,withKey?1:0);if(withKey)assert.ok(String(auth[0]![1]).includes(`synthetic-${id}`));
  assert.equal(call.url.includes('synthetic'),false);assert.equal(JSON.stringify(found).includes('synthetic'),false);
  const saved=await app.services.storage.affiliations!.writeAffiliation(ref,found.value!,ctx);assert.equal(saved.value?.status,'written');
  assert.deepEqual((await app.services.storage.affiliations!.readAffiliation(ref,ctx)).value,found.value);
  assert.equal(JSON.stringify(await app.services.settings.readModule('abstract')).includes('synthetic'),false);
 } finally {await app.stop();}
});
it('默认/空列表注入国家机构Key，保留开关顺序；清除仅解除对应来源引用',async()=>{
 const values=new Map<string,string>();
 const store:CredentialStore={backend:'file',resolve:async k=>values.get(k)??null,store:async(k,v)=>{values.set(k,v);},remove:async k=>{values.delete(k);},list:async()=>[...values.keys()]};
 const settings=createMockSettingsStore();const manager=createSourceCredentialManager(store,settings);await manager.save('openalex','synthetic');await manager.save('crossref','synthetic-plus');
 const runtime=withSourceCredentials(settings,manager);
 let config=(await runtime.readModule('abstract'))!;
 for(const id of ids)assert.equal(config.fields.find(f=>f.field==='affiliation')!.providers.find(p=>p.id===id)!.credentialRef,`pe-source.${id}`);
 config=buildDefaultModuleSettings('affiliation','2026-10-27T00:00:00Z');const field=config.fields.find(f=>f.field==='affiliation')!;field.providers=[];await settings.writeModule(config);
 assert.equal((await runtime.readModule('abstract'))!.fields.find(f=>f.field==='affiliation')!.providers.find(p=>p.id==='openalex')!.credentialRef,'pe-source.openalex');
 config=buildDefaultModuleSettings('affiliation','2026-10-27T00:00:00Z');const savedField=config.fields.find(f=>f.field==='affiliation')!;savedField.providers.forEach(p=>{p.enabled=p.id!=='openalex';if(p.id==='openalex')p.credentialRef='legacy-affiliation';});await settings.writeModule(config);
 const loaded=(await runtime.readModule('abstract'))!.fields.find(f=>f.field==='affiliation')!;assert.deepEqual(loaded.providers.map(p=>[p.id,p.enabled,p.order]),savedField.providers.map(p=>[p.id,p.enabled,p.order]));
 await manager.clear('openalex');assert.equal((await settings.readModule('affiliation'))!.fields.find(f=>f.field==='affiliation')!.providers.find(p=>p.id==='openalex')!.credentialRef,null);assert.ok(await manager.masked('crossref'));
});
it('独立机构设置优先，缺失时兼容旧abstract配置；其他来源不注入共享Key',async()=>{
 const legacy=buildDefaultModuleSettings('affiliation','2026-10-27T00:00:00Z');legacy.moduleId='abstract';legacy.fields[0]!.enabled=false;
 const settings=createMockSettingsStore([legacy]);
 const store:CredentialStore={backend:'file',resolve:async()=>null,store:async()=>{},remove:async()=>{},list:async()=>[]};
 const runtime=withSourceCredentials(settings,createSourceCredentialManager(store,settings));
 assert.equal((await runtime.readModule('abstract'))!.fields.find(f=>f.field==='affiliation')!.enabled,false);
 const dedicated=buildDefaultModuleSettings('affiliation','2026-10-27T00:00:00Z');dedicated.fields[0]!.providers.find(p=>p.id==='pubmed')!.credentialRef='legacy-pubmed';await settings.writeModule(dedicated);
 const found=(await runtime.readModule('abstract'))!.fields.find(f=>f.field==='affiliation')!;assert.equal(found.enabled,true);assert.equal(found.providers.find(p=>p.id==='pubmed')!.credentialRef,'legacy-pubmed');
});
