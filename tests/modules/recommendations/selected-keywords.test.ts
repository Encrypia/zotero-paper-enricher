import assert from 'node:assert/strict';
import test from 'node:test';
import { createKeywordIndex } from '../../../src/contracts/keywords.js';
import { fixtureProvenance, createMockServices } from '../../../src/contracts/mocks/index.js';
import { succeeded } from '../../../src/contracts/results.js';
import { createSelectedKeywordProbe } from '../../../src/modules/recommendations/selected-keywords.js';
import { buildTestWorld, makeEdge, makeWork, itemRef, testContext } from './helpers.js';

test('只读取选中文献关键词，不搜索全库；大小写与英文边界匹配，单批复用索引', async () => {
  const {services}=createMockServices();
  const reads:string[]=[];
  services.keywords.search=async()=>{throw Error('Must not search library');};
  services.storage.keywords={
    ...services.storage.keywords!,
    async readItemIndex(item){
      reads.push(item.itemKey);
      assert.equal(item.itemKey,'SELECTED');
      return succeeded(createKeywordIndex({provenance:fixtureProvenance(),topics:[{term:'SPR',normalized:'spr',language:'en',source:'model',evidenceRefs:[]}]}),fixtureProvenance());
    },
  };
  const probe=createSelectedKeywordProbe(services.storage,[itemRef('SELECTED'),itemRef('SELECTED')],testContext());
  assert.equal((await probe('SPR biosensor')).count,1);
  assert.equal((await probe('offspring study')).count,0);
  assert.deepEqual((await probe('ＳＰＲ imaging')).relatedItemKeys,['SELECTED']);
  assert.deepEqual(reads,['SELECTED']);
});

test('有收藏夹时仍仅使用请求选中的文献作为主题匹配来源',async()=>{
  const seed=makeWork({itemKey:'SELECTED',doi:'10.1000/selected'});
  const candidate=makeWork({doi:'10.1000/candidate',title:'SPR imaging'});
  const world=buildTestWorld({identities:{SELECTED:seed},edges:[makeEdge(seed,candidate)],maxNeighborExpansions:0});
  const {services}=createMockServices();
  const reads:string[]=[];
  world.storage.storage.keywords={...services.storage.keywords!,async readItemIndex(ref){reads.push(ref.itemKey);return succeeded(createKeywordIndex({provenance:fixtureProvenance(),topics:[{term:'SPR',normalized:'spr',language:'en',source:'model',evidenceRefs:[]}]}),fixtureProvenance());}};
  world.keywords.search=async()=>{throw Error('Forbidden global search');};
  const result=await world.service.recommend({mode:'not_in_collection',collection:{libraryId:1,collectionKey:'OTHER'},includeSubcollections:false,seedItems:[itemRef('SELECTED')],excludeItems:[itemRef('SELECTED')],draftCitationKeys:null,budget:{depth:1,maxCandidates:5}},world.ctx);
  assert.equal(result.value?.[0]?.reasons.find(r=>r.kind==='topic_overlap')?.count,1);
  assert.deepEqual(reads,['SELECTED']);
});
