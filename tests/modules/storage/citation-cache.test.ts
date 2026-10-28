import assert from 'node:assert/strict';
import test from 'node:test';
import {encodeCitationCache,decodeCitationCache,citationCacheSummary} from '../../../src/modules/storage/citation-cache.js';
import {fixtureIdentity,fixtureProvenance} from '../../../src/contracts/mocks/index.js';
import {citationRecord} from '../../../src/contracts/storage.js';
import type {StoredCitationGraph} from '../../../src/contracts/storage.js';
import {renderCitationCountCell} from '../../../src/ui/display.js';
const seed=fixtureIdentity({doi:'10.1000/seed',title:'Seed title',authors:['Redundant Author']});
const edge=(doi:string|null,number?:number)=>({citingWork:seed,citedWork:fixtureIdentity({doi,title:'Discard neighbor title',authors:['Discard author']}),provenance:fixtureProvenance(),unresolved:!doi,unresolvedLabel:doi?null:'Unknown reference',...(number?{referenceNumber:number}:{})});
const graph=(edges:StoredCitationGraph['edges']):StoredCitationGraph=>({identity:seed,direction:'references',edges,counts:[{provider:'crossref',count:3,fetchedAt:fixtureProvenance().fetchedAt}],coverage:[{provider:'crossref',fetched:3,cursor:null,exhausted:true,truncatedReason:null}],schemaVersion:'1.3.7'});
test('参考文献按显式原文编号定位，未知DOI保留null，重复DOI不导致序号错位',()=>{
  const packed=encodeCitationCache(graph([edge('10.1000/third',3),edge('10.1000/first',1),edge(null,2)]));
  assert.deepEqual(packed.doiList,['10.1000/first',null,'10.1000/third']);
  assert.equal(packed.referenceOrderConfirmed,true);
  assert.deepEqual(citationRecord(decodeCitationCache(packed)).doiList,packed.doiList);
  const data=JSON.stringify(packed);
  for(const field of ['Discard neighbor title','Discard author','Redundant Author','citingWork','citedWork','journal','unresolvedLabel'])assert.equal(data.includes(field),false,field);
});
test('接口返回位置不作为原文编号；无序DOI保留待编号池，不填入错误的序号',()=>{
  const packed=encodeCitationCache(graph([edge('10.1000/third'),edge('10.1000/first'),edge(null)]));
  assert.deepEqual(packed.doiList,[null,null,null]);
  assert.deepEqual(packed.unpositionedDois,['10.1000/third','10.1000/first']);
  assert.equal(citationCacheSummary(packed).referenceOrderConfirmed,false);
  assert.equal(citationCacheSummary(packed).edgeCount,2);
  assert.equal(renderCitationCountCell(3,'referenced',true,true).text,'3*+');
  assert.equal(renderCitationCountCell(3,'citing',true,true).text,'3+');
});
test('被引只保留去重DOI，报告总数不被DOI数量替换，不保存无DOI文献元数据',()=>{
  const input=graph([edge('10.1000/one'),edge('https://doi.org/10.1000/ONE'),edge(null)]);
  input.direction='citations';input.edges=input.edges.map(value=>({...value,citingWork:value.citedWork,citedWork:seed}));
  const packed=encodeCitationCache(input);
  assert.deepEqual(packed.doiList,['10.1000/one']);
  assert.equal(citationCacheSummary(packed).count,3);
  assert.equal(citationCacheSummary(packed).edgeCount,1);
});

test('PDF编号数组已验证时保留原编号确认状态，API额外DOI池不挤占空编号',()=>{
 const identity=fixtureIdentity({doi:'10.9000/seed'}),provenance=fixtureProvenance({provider:'test',fetchedAt:'2026-10-28T00:00:00Z'});
 const cache=encodeCitationCache({identity,direction:'references',referenceDoiList:['10.9000/first',null],unpositionedDois:['10.9000/api-extra'],referenceOrderConfirmed:true,counts:[{provider:'pdf-reference-order',count:2,fetchedAt:'2026-10-28T00:00:00Z'}],coverage:[],edges:[{citingWork:identity,citedWork:fixtureIdentity({doi:'10.9000/first'}),provenance,unresolved:false,unresolvedLabel:null,referenceNumber:1},{citingWork:identity,citedWork:fixtureIdentity({doi:'10.9000/api-extra'}),provenance,unresolved:false,unresolvedLabel:null}],schemaVersion:'1.3.7'});
 assert.deepEqual(cache.doiList,['10.9000/first',null]);assert.deepEqual(cache.unpositionedDois,['10.9000/api-extra']);assert.equal(cache.referenceOrderConfirmed,true);
});

test('历史缓存即使声明已排序，已有DOI一个都未定位时也恢复未确认且保留数据',()=>{
 const input={...graph([edge('10.1000/one')]),referenceOrderConfirmed:true,referenceDoiList:[null,null,null]};
 const packed=encodeCitationCache(input);assert.equal(packed.referenceOrderConfirmed,false);
 const legacy={...packed,referenceOrderConfirmed:true};assert.equal(citationCacheSummary(legacy).referenceOrderConfirmed,false);
 const decoded=decodeCitationCache(legacy);assert.equal(decoded.referenceOrderConfirmed,false);assert.deepEqual(decoded.referenceDoiList,[null,null,null]);assert.equal(decoded.edges[0]?.citedWork.doi,'10.1000/one');
});
