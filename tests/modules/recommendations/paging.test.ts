import assert from 'node:assert/strict';
import test from 'node:test';
import {buildTestWorld,makeWork,makeEdge,itemRef} from './helpers.js';
import type {RecommendationRequest} from '../../../src/contracts/recommendations.js';

test('会话首次只补五条候选，下一批才补后五条；复用引文网络并排除已显示候选',async()=>{
  const seed=makeWork({doi:'10.1000/seed',itemKey:'SEED0001',title:'Seed'});
  const others=Array.from({length:12},(_,i)=>makeWork({doi:`10.1000/p${i}`,title:`Paper ${i}`,year:2020,issn:`${String(i).padStart(4,'0')}-1234`}));
  const world=buildTestWorld({identities:{SEED0001:seed},edges:others.map(w=>makeEdge(seed,w)),maxNeighborExpansions:0});
  const request:RecommendationRequest={mode:'not_in_collection',collection:null,includeSubcollections:false,seedItems:[itemRef('SEED0001')],excludeItems:[itemRef('SEED0001')],draftCitationKeys:null,budget:{depth:1,maxCandidates:5}};
  const session=world.service.createSession();
  const first=await session.next(request,world.ctx);assert.equal(first.value?.length,5);
  assert.equal(world.citations.statisticCalls.length,5);
  const graphCalls=world.citations.fetchCalls.length;
  const second=await session.next(request,world.ctx);assert.equal(second.value?.length,5);
  assert.equal(world.citations.statisticCalls.length,10);
  assert.equal(world.citations.fetchCalls.length,graphCalls);
  const dois=new Set(first.value!.map(v=>v.work.doi));assert.ok(second.value!.every(v=>!dois.has(v.work.doi)));
  const last=await session.next(request,world.ctx);assert.equal(last.value?.length,2);
  const empty=await session.next(request,world.ctx);assert.equal(empty.status,'not_found');
});
