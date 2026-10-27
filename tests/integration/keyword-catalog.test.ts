import assert from 'node:assert/strict';
import test from 'node:test';
import { createKeywordCatalog } from '../../src/app/keyword-catalog.js';
import { createTermLibrary } from '../../src/app/term-library.js';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { createMockJobContext, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { createKeywordIndex } from '../../src/contracts/keywords.js';
import { termKey } from '../../src/ui/terms.js';

test('关键词按文献计频，合并跨条目去重并保存历史，删除与重开保持一致且普通标签不变',async()=>{
  const zotero=createFakeZotero({items:[{key:'KEY00001',tags:['/unread']},{key:'KEY00002',tags:['source']} ]});
  const app=createPaperEnricherApp({zotero,inMemory:true});
  const store=app.services.storage,ctx=createMockJobContext(),prefs=createMemoryPrefAccess();
  const library=createTermLibrary(store.keywords,prefs);
  const term=(value:string)=>({term:value,normalized:termKey(value),source:'model' as const,language:null,evidenceRefs:[]});
  for(const [key,words] of [['KEY00001',['SPR','spr','surface plasmon resonance']],['KEY00002',['SPR','Raman']]] as const){
    const index=createKeywordIndex({provenance:fixtureProvenance(),topics:words.map(term)});
    const saved=await store.keywords!.writeItemIndex({libraryId:1,itemKey:key},index,ctx);assert.equal(saved.value?.status,'written');
  }
  const backend={listRecords:async()=> (await store.exportJson(ctx)).value!.records.filter(r=>r.kind==='keyword_index')};
  const catalog=createKeywordCatalog({backend,store:store.keywords!,library});
  assert.equal((await catalog.list(ctx)).find(v=>termKey(v.term)==='spr')?.documents,2);
  assert.equal(await catalog.merge('surface plasmon resonance','SPR',ctx),1);
  const reopened=createKeywordCatalog({backend,store:store.keywords!,library:createTermLibrary(store.keywords,prefs)});
  const after=await reopened.list(ctx);assert.equal(after.find(v=>v.term==='SPR')?.documents,2);
  assert.ok(after.find(v=>v.term==='SPR')?.aliases.includes('surface plasmon resonance'));
  assert.equal((await store.keywords!.readItemIndex({libraryId:1,itemKey:'KEY00001'},ctx)).value?.topics.length,1);
  assert.equal(await reopened.remove('SPR',ctx),2);
  assert.ok(!(await reopened.list(ctx)).some(v=>termKey(v.term)==='spr'));
  const history=await store.history({libraryId:1,itemKey:'KEY00001'},ctx);
  assert.ok(history.value!.filter(v=>v.action==='write_keyword_index').length>=3);
  const first=await zotero.Items!.getByLibraryAndKeyAsync(1,'KEY00001');
  assert.ok(first);assert.deepEqual(first.getTags(),[{tag:'/unread'}]);
});

test('删除关键词只改写命中的条目，不再逐篇重读索引，并回报进度',async()=>{
  const zotero=createFakeZotero({items:[{key:'K1'},{key:'K2'},{key:'K3'}]});
  const app=createPaperEnricherApp({zotero,inMemory:true});
  const store=app.services.storage,ctx=createMockJobContext(),prefs=createMemoryPrefAccess();
  const library=createTermLibrary(store.keywords,prefs);
  const term=(value:string)=>({term:value,normalized:termKey(value),source:'model' as const,language:null,evidenceRefs:[]});
  for(const [key,words] of [['K1',['SPR']],['K2',['Raman']],['K3',['SPR']]] as const){
    const index=createKeywordIndex({provenance:fixtureProvenance(),topics:words.map(term)});
    await store.keywords!.writeItemIndex({libraryId:1,itemKey:key},index,ctx);
  }
  const backend={listRecords:async()=> (await store.exportJson(ctx)).value!.records.filter(r=>r.kind==='keyword_index')};
  const catalog=createKeywordCatalog({backend,store:store.keywords!,library});

  // 统计删除期间的逐篇读取次数：删除应直接用列表快照判断，不再 readItemIndex。
  let reads=0;const original=store.keywords!.readItemIndex;
  store.keywords!.readItemIndex=async(item,c)=>{reads+=1;return original(item,c);};
  const progress:number[]=[];
  const changed=await catalog.remove('SPR',ctx,updated=>progress.push(updated));
  store.keywords!.readItemIndex=original;

  assert.equal(changed,2,'只改写了含 SPR 的两篇');
  assert.equal(reads,0,'删除过程中不再逐篇重读条目索引');
  assert.deepEqual(progress,[1,2],'每改写一篇回报一次进度');
  assert.equal((await store.keywords!.readItemIndex({libraryId:1,itemKey:'K2'},ctx)).value?.topics.length,1,'未命中的条目保持原样');
});
