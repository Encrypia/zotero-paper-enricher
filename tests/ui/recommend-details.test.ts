import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeDocument } from './helpers/fake-dom.js';
import { createMockServices, fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import { createMemoryPreferenceStore } from '../../src/ui/settings-state.js';
import { createRecommendController, formatReason } from '../../src/ui/recommend-controller.js';
import { mountRecommendWindow } from '../../src/ui/dom/recommend-window.js';
import type { Recommendation } from '../../src/contracts/recommendations.js';

test('直接引用理由区分候选被引用与候选引用所选论文', () => {
  const fact={kind:'cited_by_collection_item' as const,count:2,relatedItemKeys:[]};
  assert.equal(formatReason({...fact,direction:'references'}),'被2篇选中文献引用');
  assert.equal(formatReason({...fact,direction:'citations'}),'引用了2篇选中文献');
  assert.equal(formatReason({...fact,direction:null}),'与2篇选中文献有引用关联');
});

test('每次点推荐都是新的五篇：候选池顺序推进，最终一批保留现有结果', async () => {
  const {services}=createMockServices();
  let calls=0;
  let resets=0;
  const controller=createRecommendController({services,preferences:createMemoryPreferenceStore({batchSize:5}),pageSource:{
    reset(){resets++;},
    async next(request){
      assert.equal(request.budget.maxCandidates,5);
      calls++;
      const rows:Recommendation[]=Array.from({length:calls<=2?5:0},(_,i)=>({
        work:fixtureIdentity({item:null,doi:`10.1000/batch${calls}-${i}`,title:`batch ${calls} #${i}`,year:2023}),rank:i+1,
        reasons:[],scoreParts:[],totalScore:0,algorithmVersion:'test',missingData:[],coverageNotes:[],statusFlags:[],
      }));
      return succeeded(rows,fixtureProvenance());
    },
  }});
  controller.setContext({seeds:[{item:fixtureItemRef(),identity:fixtureIdentity({item:fixtureItemRef(),doi:'10.1000/s1',title:'S1',year:2020})}]});
  await controller.run();
  assert.equal(calls,1);
  assert.equal(controller.state.candidates.length,5,'第一批 5 篇');
  assert.equal(controller.state.visibleCount,5);
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(calls,1,'空闲不预取');
  controller.nextBatch();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(calls,2);
  assert.equal(controller.state.candidates.length,5,'第二批直接取代第一批，不叠加');
  assert.ok(controller.state.candidates.every(view=>view.work.doi?.startsWith('10.1000/batch2')));
  controller.nextBatch();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(calls,3);
  assert.equal(controller.state.candidates.length,5,'末批没有新数据时保留已有结果');
  assert.equal(controller.state.hasMore,false);
  assert.equal(resets,1,'只在切换上下文时重置会话，不每次点击重置');
  controller.dispose();
});

test('推荐理由只显示引用、共享参考文献及真实主题匹配，缺失与来源保持在记录中', async () => {
  const doc = new FakeDocument();
  for (const id of ['config-status','seeds','candidate-list','candidate-count','btn-run','btn-more','import-preview']) doc.addElement(id);
  const { services } = createMockServices();
  services.recommendations.recommend = async () => succeeded([{
    work: fixtureIdentity({ title:'完整候选标题' }), rank:1,
    reasons:[{kind:'cited_by_collection_item',count:2,relatedItemKeys:[],direction:'references'},
      {kind:'shares_references',count:6,relatedItemKeys:[],direction:null},
      {kind:'co_cited',count:5,relatedItemKeys:[],direction:null},
      {kind:'topic_overlap',count:0,relatedItemKeys:[],direction:null},
      {kind:'high_cumulative_citations',count:100,relatedItemKeys:[],direction:null},
      {kind:'high_recent_citations',count:20,relatedItemKeys:[],direction:null,years:[2024,2025]},
      {kind:'top_journal',count:null,relatedItemKeys:[],direction:null}],
    scoreParts:[{name:'cited_by',weight:0.2,rawValue:100,normalizedValue:0.5}],totalScore:0.5,algorithmVersion:'test',missingData:['IF 未知'],
    coverageNotes:['引文来源仅部分覆盖'],statusFlags:[],
  }], fixtureProvenance());
  const controller = createRecommendController({services,preferences:createMemoryPreferenceStore()});
  controller.setContext({seeds:[{item:fixtureItemRef(),identity:fixtureIdentity({item:fixtureItemRef(),doi:'10.1000/s1',title:'S1',year:2020}),coverage:'abstract_only',hasKeywords:true}]});
  const dispose=mountRecommendWindow({controller,doc:doc.asDomDocument()});
  assert.equal(controller.state.visibleCount,0);
  await controller.run();
  // 右栏改为卡片列表：两行简短信息，完整推荐理由放在悬停提示里。
  const body=doc.getElementById('candidate-list')!;
  const card=body.children[0]!;
  assert.match(card.children[1]!.textContent!, /被引 100/);
  assert.equal(card.title,'被2篇选中文献引用；共享6篇参考文献；累计高被引；近期高被引；🔥Top期刊');
  assert.deepEqual(controller.state.candidates[0]!.missing,['IF 未知']);
  assert.deepEqual(controller.state.candidates[0]!.coverage,['引文来源仅部分覆盖']);
  dispose();
});
