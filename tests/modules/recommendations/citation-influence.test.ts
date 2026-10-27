import assert from 'node:assert/strict';
import test from 'node:test';
import { citationInfluence, citationScale } from '../../../src/modules/recommendations/citation-influence.js';
import { scoreCandidate } from '../../../src/modules/recommendations/scoring.js';
import { DEFAULT_RECOMMENDATION_WEIGHTS } from '../../../src/contracts/recommendations.js';
import type { AnnualCitations } from '../../../src/contracts/citations.js';
import { buildTestWorld, makeWork, makeEdge, itemRef, metricOf } from './helpers.js';

const now='2026-10-26T00:00:00Z';
const annual:AnnualCitations={provider:'openalex',fetchedAt:now,fromYear:2017,throughYear:2026,counts:[{year:2025,count:40},{year:2024,count:20},{year:2026,count:10000}]};

test('引用内部累计40%、近期60%，今年不计入，Top总权重15%',()=>{
  const impact=citationInfluence(100,annual,2020,now);
  assert.equal(impact.recentAverage,30);
  assert.deepEqual(impact.years,[2024,2025]);
  assert.equal(impact.normalizedValue,0.4*citationScale(100,1000)!+0.6*citationScale(30,100)!);
  assert.ok(impact.highCumulative&&impact.highRecent);
  const score=scoreCandidate({collectionLinkRaw:0,keywordMatchCount:0,citedByCount:100,citationInfluence:impact,citationSource:'s2',annualCitationSource:'openalex',impactFactor:0,topJournal:true,journalKnown:true},{weights:{...DEFAULT_RECOMMENDATION_WEIGHTS},ifScale:20});
  const cited=score.parts.find(v=>v.name==='cited_by')!;
  assert.equal(cited.weight,0.2);
  assert.deepEqual(cited.components?.map(v=>v.share),[0.4,0.6]);
  assert.deepEqual(cited.components?.map(v=>v.source),['s2','openalex']);
  assert.equal(score.parts.find(v=>v.name==='top_journal')?.weight,0.15);
  assert.equal(score.totalScore,Math.round((0.2*impact.normalizedValue!+0.15)*1e6)/1e6);
});

test('缺失逐年数据不会冒认零值或将累计权重升至100%，覆盖内省略年份才算零',()=>{
  const missing=citationInfluence(100,undefined,2020,now);
  assert.equal(missing.recentAverage,null);assert.equal(missing.highRecent,false);
  assert.equal(missing.normalizedValue,0.4*citationScale(100,1000)!);
  assert.ok(missing.missingData.some(v=>v.includes('逐年引用缺失')));
  assert.equal(citationInfluence(0,{...annual,counts:[]},2020,now).recentAverage,0);
  assert.equal(citationInfluence(100,annual,2025,now).recentAverage,null);
  assert.equal(citationInfluence(100,{...annual,throughYear:2024},2020,now).recentAverage,null);
  assert.equal(citationInfluence(null,undefined,null,now).normalizedValue,null);
});

test('完整服务为高引用和Top生成事实标签，近期活跃论文可超过历史高引用论文',async()=>{
  const seed=makeWork({doi:'10.1000/seed',itemKey:'SEED0001',year:2020});
  const old=makeWork({doi:'10.1000/old',year:2010,title:'Old',issn:'1234-5678'});
  const hot=makeWork({doi:'10.1000/hot',year:2020,title:'Hot',issn:'1234-5678'});
  const world=buildTestWorld({identities:{SEED0001:seed},edges:[makeEdge(seed,old),makeEdge(seed,hot)],statistics:{'doi:10.1000/old':1000,'doi:10.1000/hot':200},metrics:{'1234-5678':[metricOf('1234-5678',{topJournal:true})]},maxNeighborExpansions:0});
  const original=world.citations.statistics;
  world.citations.statistics=async(work,ctx)=>{
    const result=await original(work,ctx);
    if(result.value)result.value.annualCitations={...annual,counts:work.doi===hot.doi?[{year:2024,count:50},{year:2025,count:50}]:[]};
    return result;
  };
  const result=await world.service.recommend({mode:'not_in_collection',collection:null,includeSubcollections:false,seedItems:[itemRef('SEED0001')],excludeItems:[itemRef('SEED0001')],draftCitationKeys:null,budget:{depth:1,maxCandidates:5}},{...world.ctx,now:()=>now});
  assert.equal(result.value?.[0]?.work.doi,hot.doi);
  assert.ok(result.value![0]!.reasons.some(v=>v.kind==='high_recent_citations'));
  assert.ok(result.value![0]!.reasons.some(v=>v.kind==='high_cumulative_citations'));
  assert.ok(result.value![0]!.reasons.some(v=>v.kind==='top_journal'));
  assert.equal(result.value![1]!.reasons.some(v=>v.kind==='high_recent_citations'),false);
});
