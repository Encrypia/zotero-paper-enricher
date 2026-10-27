import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { CredentialStore } from '../../src/app/adapters/credentials.js';
import { createSourceCredentialManager, withSourceCredentials, sourceCredentialId } from '../../src/app/source-credentials.js';
import { createMockSettingsStore } from '../../src/contracts/mocks/services.js';
import { buildDefaultModuleSettings } from '../../src/ui/settings-state.js';

it('来源密钥独立存储、重建后可用，普通设置只注入引用，清除互不影响', async () => {
  const secrets = new Map<string,string>([['pe-ai.deepseek','synthetic-ai']]);
  const store:CredentialStore = { backend:'file', resolve:async id=>secrets.get(id)??null,
    store:async(id,value)=>{secrets.set(id,value);}, remove:async id=>{secrets.delete(id);}, list:async()=>[...secrets.keys()] };
  const config=buildDefaultModuleSettings('citations','2026-10-27T00:00:00Z');
  const settings=createMockSettingsStore([config]);
  const manager=createSourceCredentialManager(store,settings);
  for(const id of ['openalex','semantic_scholar','crossref']) {
    assert.equal(await manager.save(id,` synthetic-${id}-1234 `),sourceCredentialId(id));
    assert.match((await manager.masked(id))!,/1234$/);
    assert.equal((await manager.masked(id))!.includes('synthetic'),false);
  }
  assert.throws(()=>sourceCredentialId('unknown'));
  await assert.rejects(manager.save('openalex','  '));
  const runtime=withSourceCredentials(settings,createSourceCredentialManager(store,settings));
  const loaded=(await runtime.readModule('citations'))!;
  assert.deepEqual(loaded.fields.map(f=>f.providers.map(p=>[p.id,p.enabled,p.order])),config.fields.map(f=>f.providers.map(p=>[p.id,p.enabled,p.order])));
  for(const p of loaded.fields.flatMap(f=>f.providers))if(['openalex','semantic_scholar','crossref'].includes(p.id))assert.equal(p.credentialRef,`pe-source.${p.id}`);
  assert.equal(JSON.stringify(await settings.readModule('citations')).includes('synthetic'),false);
  await manager.clear('openalex');
  assert.equal(await manager.masked('openalex'),null);
  assert.ok(await manager.masked('crossref'));
  assert.equal(secrets.get('pe-ai.deepseek'),'synthetic-ai');
  assert.equal(await manager.activeRef('openalex','pe-ai.deepseek'),null);
  assert.equal(await manager.activeRef('openalex','pe-source.crossref'),null);
  await settings.resetModule('citations');
  assert.equal((await runtime.readModule('citations'))!.fields.flatMap(f=>f.providers).find(p=>p.id==='crossref')!.credentialRef,'pe-source.crossref');
});

it('旧引用可显示掩码，清除只解除引用而不删除未知共享密钥', async()=>{
  const config=buildDefaultModuleSettings('citations','2026-10-27T00:00:00Z');
  config.fields.forEach(f=>f.providers.forEach(p=>{if(p.id==='openalex')p.credentialRef='legacy';}));
  const settings=createMockSettingsStore([config]);
  const secrets=new Map([['legacy','synthetic-legacy-5678']]);
  const store:CredentialStore={backend:'file',resolve:async id=>secrets.get(id)??null,store:async(id,v)=>{secrets.set(id,v);},remove:async id=>{secrets.delete(id);},list:async()=>[...secrets.keys()]};
  const manager=createSourceCredentialManager(store,settings);
  assert.match((await manager.masked('openalex'))!,/5678$/);
  await manager.clear('openalex');
  assert.equal(await manager.masked('openalex'),null);
  assert.ok(secrets.has('legacy'));
});
