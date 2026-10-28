import assert from 'node:assert/strict';
import test from 'node:test';
import { directSeedCount } from '../../../src/modules/recommendations/graph.js';
import {buildTestWorld,makeWork,makeEdge,itemRef} from './helpers.js';

test('直接关联篇数跨方向去重，不使用共享参考文献数量冒充',()=>{
  assert.equal(directSeedCount([
    {kind:'cited_by_collection_item',direction:'references',count:2,relatedItemKeys:['A','B']},
    {kind:'cited_by_collection_item',direction:'citations',count:1,relatedItemKeys:['A']},
    {kind:'shares_references',direction:null,count:1000,relatedItemKeys:['C']},
  ]),2);
});

test('候选截断之前优先连接更多种子，结果也优先关联而非全局被引',async()=>{
  const a=makeWork({doi:'10.1000/a',itemKey:'A',title:'A'}),b=makeWork({doi:'10.1000/b',itemKey:'B',title:'B'});
  const connected=makeWork({doi:'10.1000/z',title:'关联两篇'}),popular=makeWork({doi:'10.1000/c',title:'只关联一篇但高被引'});
  const world=buildTestWorld({identities:{A:a,B:b},edges:[makeEdge(a,connected),makeEdge(connected,b),makeEdge(a,popular)],statistics:{'doi:10.1000/z':0,'doi:10.1000/c':100000},maxNeighborExpansions:0});
  const request={mode:'not_in_collection' as const,collection:null,includeSubcollections:false,seedItems:[itemRef('A'),itemRef('B')],excludeItems:[],draftCitationKeys:null,budget:{depth:1,maxCandidates:1}};
  const one=await world.service.recommend(request,world.ctx);assert.equal(one.value?.[0]?.work.doi,connected.doi);
  const both=await world.service.recommend({...request,budget:{depth:1,maxCandidates:10}},world.ctx);assert.equal(both.value?.length,2);assert.equal(both.value?.[0]?.work.doi,connected.doi);
});
