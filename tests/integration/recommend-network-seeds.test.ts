import assert from 'node:assert/strict';
import test from 'node:test';
import { recommendationSeeds } from '../../src/app/recommend-seeds.js';
import { createMockJobContext, createMockServices, fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';

test('网络种子保留真实年份、原始边和单来源计数；列表长度不能冒充总被引',async()=>{
  const {services}=createMockServices(),item=fixtureItemRef(),identity=fixtureIdentity({item,year:2018});
  services.storage.readCitationGraph=async(_identity,direction)=>succeeded({identity,direction,edges:[],counts:direction==='citations'?[
    {provider:'openalex',count:128,fetchedAt:'2026-10-27T00:00:00Z'},
    {provider:'crossref',count:80,fetchedAt:'2026-10-26T00:00:00Z'},
  ]:[],coverage:[],schemaVersion:'1'},fixtureProvenance());
  const result=await recommendationSeeds([{item,identity,label:'Seed',material:null,notes:[]}],services,createMockJobContext());
  assert.equal(result[0]!.identity?.year,2018);
  assert.equal(result[0]!.citationsCount,128);
  assert.equal(result[0]!.citationSource,'openalex');
  assert.equal(result[0]!.citationFetchedAt,'2026-10-27T00:00:00Z');
  assert.equal(result[0]!.referencesCount,null);
  assert.deepEqual(result[0]!.citationEdges,[]);
});
