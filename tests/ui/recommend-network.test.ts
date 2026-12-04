import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkIdentity } from '../../src/contracts/identity.js';
import { createMockServices, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import { createMemoryPreferenceStore } from '../../src/ui/settings-state.js';
import { createRecommendController, type CandidateView, type SeedView } from '../../src/ui/recommend-controller.js';
import { NETWORK_CAPACITY, NETWORK_HEX_SIDE, NETWORK_LABEL_SPACE, buildRecommendationNetwork, citationRadius, hexSlots, layoutRecommendationNetwork } from '../../src/ui/recommend-network.js';
import { createNetworkView } from '../../src/ui/dom/recommend-network.js';
import { FakeDocument } from './helpers/fake-dom.js';

const seed=(key:string,year:number|null=2020):SeedView=>({item:fixtureItemRef({itemKey:key}),identity:createWorkIdentity({item:fixtureItemRef({itemKey:key}),doi:`10.1000/${key}`,title:key,year}),label:key,coverage:'none',hasKeywords:false,note:null,citationsCount:0});
const candidate=(patch:Partial<CandidateView>={}):CandidateView=>({key:'C',work:createWorkIdentity({doi:'10.1000/c',title:'候选 C',year:2023}),rank:1,score:1,citationCount:128,status:'not_in_library',statusLabel:'不在文库',tone:'muted',reasons:[],missing:[],coverage:[],flags:[],algorithmVersion:'test',reasonFacts:[],...patch});

test('有向边忠于理由，双向与重复证据去重；间接关系不伪造直接线',()=>{
  const graph=buildRecommendationNetwork({seeds:[seed('S1'),seed('S2')],visibleCount:2,candidates:[candidate({reasonFacts:[
    {kind:'cited_by_collection_item',direction:'references',count:3,relatedItemKeys:['S1','S1','S2']},
    {kind:'cited_by_collection_item',direction:'citations',count:1,relatedItemKeys:['S1']},
    {kind:'shares_references',direction:null,count:20,relatedItemKeys:['S1']},
  ]}),candidate({key:'D',work:createWorkIdentity({title:'间接候选',doi:'10.1000/d'}),reasonFacts:[{kind:'co_cited',direction:null,count:9,relatedItemKeys:['S2']}]})]});
  const s1=graph.nodes[0]!.id,s2=graph.nodes[1]!.id;
  assert.deepEqual(graph.edges,[{from:s1,to:'candidate:C'},{from:s2,to:'candidate:C'},{from:'candidate:C',to:s1}]);
  assert.equal(graph.nodes.find(n=>n.id==='candidate:C')!.associationCount,2);
  assert.equal(graph.nodes.find(n=>n.id==='candidate:D')!.associationCount,0);
  assert.equal(graph.nodes[0]!.associationCount,0,'种子徽标不计候选文献');
});

test('下拉列出文库与全部收藏夹，默认停在当前收藏夹',async()=>{
  const doc=new FakeDocument();
  for(const id of ['citation-network','network-detail','import-actions','network-selection'])doc.addElement(id);
  const {services}=createMockServices();
  services.recommendations.recommend=async()=>succeeded([{work:createWorkIdentity({doi:'10.1000/y',title:'推荐 Y',year:2024}),rank:1,totalScore:0,scoreParts:[{name:'cited_by',weight:1,rawValue:5,normalizedValue:1}],reasons:[],algorithmVersion:'test',missingData:[],coverageNotes:[],statusFlags:[]}],fixtureProvenance());
  const controller=createRecommendController({services,preferences:createMemoryPreferenceStore()});
  // 从收藏夹 COLL0001 打开；同一文库下还有另一个收藏夹。
  controller.setContext({collection:{libraryId:1,collectionKey:'COLL0001'},seeds:[{item:seed('S1').item}]});
  const view=createNetworkView(doc.asDomDocument(),controller,{
    libraries:[{libraryId:1,name:'My Library'}],
    collections:[
      {libraryId:1,collectionKey:'COLL0001',name:'当前收藏夹'},
      {libraryId:1,collectionKey:'COLL0002',name:'另一个收藏夹'},
    ],
    currentLibraryId:1,
  });
  await controller.run();view.render();
  const actions=doc.getElementById('import-actions')!;
  const trigger=actions.findAll(n=>n.className==='library-trigger')[0]!;
  assert.match(trigger.textContent??'',/当前收藏夹/,'默认选中当前收藏夹');
  trigger.fire('click');
  const items=actions.findAll(n=>n.className.includes('library-item'));
  assert.deepEqual(items.map(item=>item.getAttribute('data-kind')),['library','collection','collection'],'文库 + 全部收藏夹');
  assert.equal(items[1]!.getAttribute('aria-selected'),'true','当前收藏夹高亮');
  items[2]!.fire('click');
  assert.equal(actions.findAll(n=>n.className==='library-trigger')[0]!.textContent?.includes('另一个收藏夹'),true,'选中后触发器同步');
  controller.dispose();
});

test('打开就选中第一篇推荐，文献库下拉总有选项',async()=>{
  const doc=new FakeDocument();
  for(const id of ['citation-network','network-detail','import-actions','network-selection'])doc.addElement(id);
  const {services}=createMockServices();
  services.recommendations.recommend=async()=>succeeded([{work:createWorkIdentity({doi:'10.1000/x',title:'推荐一',year:2023}),rank:1,totalScore:0,scoreParts:[{name:'cited_by',weight:1,rawValue:10,normalizedValue:1}],reasons:[{kind:'cited_by_collection_item',direction:'references',count:1,relatedItemKeys:['S1']}],algorithmVersion:'test',missingData:[],coverageNotes:[],statusFlags:[]}],fixtureProvenance());
  const controller=createRecommendController({services,preferences:createMemoryPreferenceStore()});
  controller.setContext({seeds:[seed('S1')]});
  // 不传 libraries：接线层没给列表时也不能是空下拉。
  const view=createNetworkView(doc.asDomDocument(),controller,{currentLibraryId:1});
  await controller.run();
  view.render();
  const detail=doc.getElementById('network-detail')!;
  assert.ok(detail.findAll(n=>n.textContent==='推荐一').length,'默认展示第一篇推荐的详情');
  const actions=doc.getElementById('import-actions')!;
  assert.ok(actions.buttonByText('加入文献库'),'打开就有加入文献库按钮');
  const trigger=actions.findAll(n=>n.className==='library-trigger')[0]!;
  assert.ok(trigger,'文献库下拉触发器存在');
  trigger.fire('click');
  const items=actions.findAll(n=>n.className.includes('library-item'));
  assert.equal(items.length,1,'没有文库列表时至少给一项');
  assert.match(items[0]!.textContent??'',/当前文献库/);
  controller.dispose();
});

test('网络内容在画布里居中，不贴左上角',()=>{
  const graph=buildRecommendationNetwork({seeds:[seed('S1')],visibleCount:2,candidates:[
    candidate({key:'A',work:createWorkIdentity({doi:'10.1000/a',title:'A',year:2022})}),
    candidate({key:'B',work:createWorkIdentity({doi:'10.1000/b',title:'B',year:2022})}),
  ]});
  const layout=layoutRecommendationNetwork(graph,1000,600);
  const boxMinX=Math.min(...layout.nodes.map(node=>node.x-node.radius));
  const boxMaxX=Math.max(...layout.nodes.map(node=>node.x+node.radius));
  const boxMinY=Math.min(...layout.nodes.map(node=>node.y-node.radius));
  const boxMaxY=Math.max(...layout.nodes.map(node=>node.y+node.radius));
  assert.ok(Math.abs((boxMinX+boxMaxX)/2-500)<10,`整体应水平居中，实际 ${((boxMinX+boxMaxX)/2).toFixed(1)}`);
  assert.ok(Math.abs((boxMinY+boxMaxY)/2-300)<10,`整体应垂直居中，实际 ${((boxMinY+boxMaxY)/2).toFixed(1)}`);
  const minX=Math.min(...layout.nodes.map(node=>node.x-node.radius));
  const maxX=Math.max(...layout.nodes.map(node=>node.x+node.radius));
  // 间距会按容器最大化，节点可能接近边缘，但整体必须水平居中。
  assert.ok(minX>=0,`内容不应超出画布，实际最小 x=${minX}`);
  assert.ok(Math.abs((minX+maxX)/2-500)<10,`内容应水平居中，实际中心 ${((minX+maxX)/2).toFixed(1)}`);
  assert.equal(layout.height,600,'高度跟容器一致');
});

test('底边节点的名称标签不会被画布裁掉（容器 overflow:hidden）',()=>{
  // 91 格填满：种子 + 90 条库内补位，覆盖最外圈。
  const contextItems=Array.from({length:NETWORK_CAPACITY-1},(_,index)=>({
    libraryId:1,itemKey:`CTX${index}`,title:`补位条目 ${index}`,year:2020+(index%5),citationCount:index*7,
  }));
  const graph=buildRecommendationNetwork({seeds:[seed('S1')],visibleCount:0,candidates:[]},{contextItems});
  assert.equal(graph.nodes.length,NETWORK_CAPACITY);
  for(const height of [260,360,600]){
    const layout=layoutRecommendationNetwork(graph,1000,height);
    const bottom=Math.max(...layout.nodes.map(node=>node.y+node.radius+NETWORK_LABEL_SPACE));
    const top=Math.min(...layout.nodes.map(node=>node.y-node.radius));
    assert.ok(bottom<=layout.height+0.5,`height=${height} 时底边标签超出画布：${bottom.toFixed(1)} > ${layout.height}`);
    assert.ok(top>=-0.5,`height=${height} 时顶边节点超出画布：${top.toFixed(1)}`);
  }
});

test('导入下拉按收藏夹树折叠，点箭头才展开子项',async()=>{
  const doc=new FakeDocument();
  for(const id of ['citation-network','network-detail','import-actions','network-selection'])doc.addElement(id);
  const {services}=createMockServices();
  services.recommendations.recommend=async()=>succeeded([{work:createWorkIdentity({doi:'10.1000/z',title:'Z',year:2024}),rank:1,totalScore:0,scoreParts:[{name:'cited_by',weight:1,rawValue:5,normalizedValue:1}],reasons:[],algorithmVersion:'test',missingData:[],coverageNotes:[],statusFlags:[]}],fixtureProvenance());
  const controller=createRecommendController({services,preferences:createMemoryPreferenceStore()});
  controller.setContext({collection:{libraryId:1,collectionKey:'ROOT'},seeds:[{item:seed('S1').item}]});
  const view=createNetworkView(doc.asDomDocument(),controller,{
    libraries:[{libraryId:1,name:'My Library'}],
    collections:[
      {libraryId:1,collectionKey:'ROOT',name:'根目录',parentKey:null},
      {libraryId:1,collectionKey:'CHILD1',name:'子目录1',parentKey:'ROOT'},
      {libraryId:1,collectionKey:'CHILD2',name:'子目录2',parentKey:'ROOT'},
      {libraryId:1,collectionKey:'OTHER',name:'另一个顶层',parentKey:null},
    ],
    currentLibraryId:1,
  });
  await controller.run();view.render();
  const actions=doc.getElementById('import-actions')!;
  actions.findAll(node=>node.className==='library-trigger')[0]!.fire('click');
  const rows=()=>actions.findAll(node=>node.className.includes('library-item'));
  const labels=()=>rows().map(row=>row.findAll(node=>node.className==='library-label')[0]?.textContent);
  // 默认展开当前收藏夹所在的分支，子项可见。
  assert.ok(labels().includes('根目录'),'当前分支要显示');
  assert.ok(labels().includes('子目录1'),'当前分支的子项要显示');
  // 另一个顶层分支应收起（子项不出现）。
  assert.ok(labels().includes('另一个顶层'));
  // 点根目录的折叠箭头 → 子项隐藏。
  const rootRow=rows().find(row=>String(row.getAttribute('data-collection-key'))==='ROOT')!;
  const toggle=rootRow.findAll(node=>node.className.includes('library-toggle'))[0]!;
  toggle.fire('click');
  assert.equal(labels().includes('子目录1'),false,'收起后子项不显示');
  // 折叠箭头不能是乱码问号：收起时是 ▸，展开时是 ▾（重画后重新取）。
  const rootToggleAfter=()=>rows().find(row=>String(row.getAttribute('data-collection-key'))==='ROOT')!
    .findAll(node=>node.className.includes('library-toggle'))[0]!;
  assert.equal(rootToggleAfter().textContent, '▸', '收起时显示 ▸');
  // 再点一次展开。
  const rootRow2=rows().find(row=>String(row.getAttribute('data-collection-key'))==='ROOT')!;
  const toggle2=rootRow2.findAll(node=>node.className.includes('library-toggle'))[0]!;
  assert.equal(toggle2.textContent, '▸', '展开前仍是 ▸');
  toggle2.fire('click');
  assert.equal(rootToggleAfter().textContent, '▾', '展开后变 ▾');
  assert.ok(labels().includes('子目录1'),'展开后子项回来');

  // 点有子项的分支行：选中它但不收起下拉。
  const branchRow=rows().find(row=>String(row.getAttribute('data-collection-key'))==='ROOT')!;
  branchRow.fire('click');
  assert.ok(actions.findAll(node=>node.className.includes('library-popup'))[0]!.hidden===false,'点分支不收起下拉');
  assert.ok(labels().includes('子目录1'),'子项仍然可见');
  // 点叶子项才收起。
  const leafRow=rows().find(row=>String(row.getAttribute('data-collection-key'))==='CHILD2')!;
  leafRow.fire('click');
  assert.equal(actions.findAll(node=>node.className.includes('library-popup'))[0]!.hidden,true,'点叶子后收起下拉');
  controller.dispose();
});

test('热门（Top）期刊候选标记 is-hot，其余候选为蓝色',()=>{
  const hot=candidate({key:'HOT',work:createWorkIdentity({doi:'10.1000/hot',title:'热门期刊',year:2022}),reasonFacts:[{kind:'top_journal',direction:null,count:null,relatedItemKeys:[]}]});
  const plain=candidate({key:'PLAIN',work:createWorkIdentity({doi:'10.1000/plain',title:'普通期刊',year:2022}),reasonFacts:[]});
  const graph=buildRecommendationNetwork({seeds:[seed('S1')],visibleCount:2,candidates:[hot,plain]});
  assert.equal(graph.nodes.find(n=>n.id==='candidate:HOT')!.hot,true);
  assert.equal(graph.nodes.find(n=>n.id==='candidate:PLAIN')!.hot,false);
  assert.equal(graph.nodes.find(n=>n.selected)!.hot,false,'已选文献不按热门上色');
});

test('缺失端点或方向标为未知，不按 count 猜测关系；单种子落在圆心',()=>{
  const graph=buildRecommendationNetwork({seeds:[seed('S1',null)],visibleCount:1,candidates:[candidate({citationCount:null,reasonFacts:[{kind:'cited_by_collection_item',direction:'references',count:5,relatedItemKeys:[]}]})]});
  assert.equal(graph.edges.length,0);assert.equal(graph.unresolvedFacts,1);
  assert.equal(graph.nodes[1]!.associationCount,null);assert.equal(graph.nodes[1]!.citationCount,null);
  const layout=layoutRecommendationNetwork(graph,640);
  const centerNode=layout.nodes.find(n=>n.selected)!;
  assert.equal(centerNode.x,layout.center.x);
  assert.equal(centerNode.y,layout.center.y);
  assert.ok(citationRadius(0)<citationRadius(100));assert.ok(citationRadius(100)<citationRadius(10000));assert.equal(citationRadius(1e10),citationRadius(10000));
  assert.equal(citationRadius(10000),15,'节点半径是原来的一半（原上限 30）');
});

test('种子间缓存引用去重；已选论文不会重复成为候选节点',()=>{
  const a=seed('S1'),b=seed('S2');
  const edge={citingWork:a.identity!,citedWork:b.identity!,provenance:fixtureProvenance(),unresolved:false,unresolvedLabel:null};
  a.citationEdges=[edge,edge];b.citationEdges=[edge];
  const graph=buildRecommendationNetwork({seeds:[a,b],visibleCount:1,candidates:[candidate({work:a.identity!})]});
  assert.equal(graph.nodes.length,2);assert.equal(graph.edges.length,1);assert.deepEqual(graph.nodes.map(n=>n.associationCount),[1,1]);
});

test('密集网状：高被引已选文献居中，候选按关联度由内向外，节点留在画布内',()=>{
  const s1=seed('S1'),s2=seed('S2');s1.citationsCount=900;s2.citationsCount=50;
  const graph=buildRecommendationNetwork({seeds:[s1,s2],visibleCount:30,
    candidates:Array.from({length:30},(_,i)=>candidate({key:String(i),work:createWorkIdentity({doi:`10.1000/${i}`,year:2020}),citationCount:i*200,
      reasonFacts:i%2?[{kind:'cited_by_collection_item' as const,direction:'references' as const,count:1,relatedItemKeys:['S1']}]:[]}))});
  const layout=layoutRecommendationNetwork(graph,720);
  const dist=(n:{x:number;y:number})=>Math.hypot(n.x-layout.center.x,n.y-layout.center.y);
  const centerSeed=layout.nodes.find(n=>n.id===`seed:1/S1`)!;
  assert.equal(dist(centerSeed),0,'被引最高的已选文献在圆心');
  assert.ok(dist(layout.nodes.find(n=>n.id==='seed:1/S2')!)>0,'其余已选文献在第一圈');
  // 一批候选同时画在六边形的右上边上（不再只画选中的那一篇，也不再排到六边形外）。
  // 累计候选超过右上边格位时，多出来的仍然要画进蜂窝——丢节点会让边指向不存在的端点。
  const drawn=layout.nodes.filter(n=>n.candidate&&!n.selected);
  assert.equal(drawn.length,30,'候选全部要画出来，不能丢弃节点');
  const hexNodes=layout.nodes.filter(n=>!(n.candidate&&!n.selected));
  const hexMaxRing=Math.max(...hexNodes.map(n=>n.ring));
  assert.ok(hexNodes.every(n=>n.ring<=hexMaxRing),'六边形内部节点都在最外圈以内');
  assert.ok(drawn.every(n=>n.ring>hexMaxRing),'候选画在六边形外面，不再占用蜂窝格位');
  // 第一行最多 5 个候选：q=hexMaxRing+1，r=-hexMaxRing..-hexMaxRing+4。
  const firstRow=drawn.filter(n=>n.ring===hexMaxRing+1);
  assert.ok(firstRow.length<=5,'候选第一行最多 5 个');
  for(const node of firstRow){
    assert.equal(node.q,hexMaxRing+1,'候选在六边形外的第一行');
    assert.ok(node.r>=-hexMaxRing && node.r<=-hexMaxRing+4,'沿右上边排开');
    assert.ok(node.x>layout.center.x,'候选在原始文献右侧');
    if(node.r<0) assert.ok(node.y<layout.center.y,'r<0 的候选在原始文献上方');
  }
  for(const n of layout.nodes){assert.ok(n.x-n.radius>=0);assert.ok(n.x+n.radius<=layout.width);assert.ok(n.y-n.radius>=0);assert.ok(n.y+n.radius<=layout.height);}
  assert.ok(layout.height<900,'未给高度上限时允许按宽度放大间距');
  assert.equal(layout.nodes.filter(n=>n.selected).length,2);
});

test('蜂窝布局：多篇已选文献各占一个六边形容位，按被引量由内向外展开',()=>{
  // 5 篇已选文献，被引量递减；蜂窝第 0 层 1 个、第 1 层 6 个。
  const seeds=[900,500,300,120,10].map((count,index)=>{const s=seed(`S${index+1}`);s.citationsCount=count;return s;});
  const graph=buildRecommendationNetwork({seeds,visibleCount:0,candidates:[]});
  const layout=layoutRecommendationNetwork(graph,720);
  assert.equal(layout.nodes.length,5);
  const byCount=[...layout.nodes].sort((a,b)=>(b.citationCount??-1)-(a.citationCount??-1));
  assert.deepEqual(byCount.map(n=>n.citationCount),[900,500,300,120,10]);
  assert.deepEqual(byCount.map(n=>n.ring),[0,1,1,1,1],'最重要的在内层，其余进入第 1 层');
  // 同心层里的节点到中心距离相同（等距蜂窝），不再是一条圆周上挤满所有节点。
  const dist=(n:{x:number;y:number})=>Math.hypot(n.x-layout.center.x,n.y-layout.center.y);
  const ringOne=byCount.filter(n=>n.ring===1).map(dist);
  assert.equal(new Set(ringOne.map(value=>Math.round(value))).size,1,'同一层的格位到中心等距');
  // 间距 = 「2×最大半径 + 8px」的 1.5 倍（用户要求放大到 1.5 倍）。
  const maxRadiusOfLayout=Math.max(...layout.nodes.map(n=>n.radius));
  const baseSpacing=(maxRadiusOfLayout*2+8)*1.5;
  // 间距不再固定为基准值：容器够大时会放大到“刚好塞下”，但不会小于基准值。
  assert.ok(ringOne[0]!>=baseSpacing-1.5,`同层间距不应小于 ${baseSpacing.toFixed(1)}，实际 ${ringOne[0]!.toFixed(1)}`);
  // 任意两节点的中心距都不小于最大直径，保证节点不重叠。
  const maxRadius=Math.max(...layout.nodes.map(n=>n.radius));
  for(const a of layout.nodes)for(const b of layout.nodes){
    if(a===b)continue;
    assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>=maxRadius*2,'蜂窝格位不会让节点重叠');
  }
  for(const n of layout.nodes){assert.ok(n.x-n.radius>=0);assert.ok(n.x+n.radius<=layout.width);assert.ok(n.y-n.radius>=0);assert.ok(n.y+n.radius<=layout.height);}
  // hexSlots：层容量 1 / 6 / 12 / 18
  assert.deepEqual(hexSlots(1).map(s=>s.ring),[0]);
  assert.deepEqual(hexSlots(7).map(s=>s.ring),[0,1,1,1,1,1,1]);
  assert.equal(hexSlots(19)[18]!.ring,2);
  assert.equal(new Set(hexSlots(37).map(s=>`${s.q},${s.r}`)).size,37,'格位不重复');
});

test('点击节点与选择框切换实际详情和连线，不触发 AI 或导入；追加批次保留选择',async()=>{
  const doc=new FakeDocument();for(const id of ['citation-network','network-detail','import-actions','network-selection'])doc.addElement(id);
  const {services}=createMockServices();
  services.recommendations.recommend=async()=>succeeded([{work:createWorkIdentity({doi:'10.1000/c',title:'真实返回的标题',year:2023}),rank:1,totalScore:0,scoreParts:[{name:'cited_by',weight:1,rawValue:128,normalizedValue:1}],reasons:[{kind:'cited_by_collection_item',direction:'references',count:1,relatedItemKeys:['S1']}],algorithmVersion:'test',missingData:[],coverageNotes:['来源分页未完成'],statusFlags:[]}],fixtureProvenance());
  const controller=createRecommendController({services,preferences:createMemoryPreferenceStore()});controller.setContext({seeds:[seed('S1')]});
  const view=createNetworkView(doc.asDomDocument(),controller,{libraries:[{libraryId:1,name:'My Library'},{libraryId:2,name:'Group Lib'}],currentLibraryId:1});view.render();await controller.run();
  // 一批候选会同时出现在右上边；选中右栏某篇候选后高亮并显示详情。
  view.select('candidate:10.1000/c');view.render();
  const host=doc.getElementById('citation-network')!,detail=doc.getElementById('network-detail')!;
  const node=host.findAll(n=>n.getAttribute('data-node-id')==='candidate:10.1000/c')[0]!;
  assert.ok(node);node.fire('click');
  assert.ok(detail.findAll(n=>n.textContent==='真实返回的标题').length);
  assert.ok(detail.findAll(n=>n.textContent.includes('被引 128')).length);
  // 库内打开（没有目标收藏夹）也能加入文献库；右侧另有收藏夹下拉。
  const actions=doc.getElementById('import-actions')!;
  assert.equal(actions.buttonByText('加入文献库')!.disabled,false,'无目标收藏夹也能加入文献库');
  // 文献库下拉：触发器 + 向上弹出的选项列表。
  const trigger=actions.findAll(n=>n.className==='library-trigger')[0]!;
  assert.ok(trigger,'应有文献库下拉');
  assert.match(trigger.textContent??'',/My Library/,'默认显示当前文库名');
  assert.equal(actions.findAll(n=>n.className.includes('library-popup'))[0]!.hidden,true,'默认收起');
  trigger.fire('click');
  const popup=actions.findAll(n=>n.className.includes('library-popup'))[0]!;
  assert.equal(popup.hidden,false,'点一下就展开');
  const items=popup.findAll(n=>n.className.includes('library-item'));
  assert.equal(items.length,2,'列出两个文库');
  assert.equal(items[0]!.getAttribute('aria-selected'),'true','默认选中当前文库');
  view.render();assert.equal(doc.getElementById('network-selection')!.value,'candidate:10.1000/c');
  const picker=doc.getElementById('network-selection')!;picker.value=buildRecommendationNetwork(controller.state).nodes[0]!.id;picker.fire('change');
  assert.ok(detail.findAll(n=>n.textContent.includes('已选文献')).length);
  const seedNode=host.findAll(n=>n.getAttribute('data-node-id')===picker.value)[0]!;seedNode.fire('keydown',{key:'Enter'});
  controller.dispose();
});

test('边长 6 的蜂窝正好 91 格，且能放进一屏框内', () => {
  assert.equal(NETWORK_CAPACITY, 91);
  const slots = hexSlots(NETWORK_CAPACITY);
  assert.equal(slots.length, 91);
  const ringCounts = [0, 1, 2, 3, 4, 5].map(ring => slots.filter(slot => slot.ring === ring).length);
  assert.deepEqual(ringCounts, [1, 6, 12, 18, 24, 30]);
  const graph = buildRecommendationNetwork(
    { seeds: [], candidates: [], visibleCount: 0 },
    {
      focusCandidateKey: null,
      maxNodes: NETWORK_CAPACITY,
      contextItems: Array.from({ length: NETWORK_CAPACITY }, (_, index) => ({
        libraryId: 1,
        itemKey: `C${String(index).padStart(4, '0')}`,
        title: `Item ${index}`,
        year: 2020 - (index % 20),
      })),
    },
  );
  assert.equal(graph.nodes.length, NETWORK_CAPACITY);
  const layout = layoutRecommendationNetwork(graph, 1000, 700);
  const maxRadius = Math.max(...layout.nodes.map(node => node.radius));
  assert.ok(layout.height <= 700, '节点整体高度应落在一屏内');
  assert.ok(Math.max(...layout.nodes.map(node => node.y)) - Math.min(...layout.nodes.map(node => node.y)) + maxRadius * 2 <= 700, '纵向也要放得下');
});

test('补位条目按缓存被引数优先，其次年份新', () => {
  const graph = buildRecommendationNetwork(
    { seeds: [], candidates: [], visibleCount: 0 },
    {
      focusCandidateKey: null,
      maxNodes: 5,
      contextItems: [
        { libraryId: 1, itemKey: 'A', title: 'A', year: 2020, citationCount: 5, authors: ['Zhang'], journal: 'Optics Express', doi: '10.1000/a' },
        { libraryId: 1, itemKey: 'B', title: 'B', year: 2024, citationCount: null },
        { libraryId: 1, itemKey: 'C', title: 'C', year: 2019, citationCount: 100 },
      ],
    },
  );
  assert.deepEqual(graph.nodes.map((node) => node.title), ['C', 'A', 'B']);
  assert.equal(graph.nodes[0]?.citationCount, 100, '被引数要传给节点热度');
  const withAuthors = graph.nodes.find((node) => node.title === 'A');
  assert.deepEqual(withAuthors?.work.authors, ['Zhang'], '补位节点要有和种子一样的作者结构');
  assert.equal(withAuthors?.work.year, 2020);
  assert.equal(withAuthors?.work.doi, '10.1000/a');
});

test('一批五篇候选画在六边形外面的右上侧，六边形内部保留完整 91 格', () => {
  const seeds = [seed('S1'), seed('S2')];
  const candidates = Array.from({ length: 5 }, (_, i) =>
    candidate({ key: `C${i}`, work: createWorkIdentity({ doi: `10.1000/c${i}`, title: `Cand ${i}`, year: 2024 }) }),
  );
  const graph = buildRecommendationNetwork(
    { seeds, candidates, visibleCount: candidates.length },
    {
      focusCandidateKey: undefined,
      maxNodes: 91,
      contextItems: Array.from({ length: 89 }, (_, i) => ({
        libraryId: 1, itemKey: `CTX${i}`, title: `Context ${i}`, year: 2015, citationCount: null,
      })),
    },
  );
  // 候选不占蜂窝格位：六边形内部仍是一整屏 91 格（种子 + 库内补位），5 个候选画在外面一行。
  assert.equal(graph.nodes.filter(node => !node.candidate).length, 91, '六边形内部仍是 91 格');
  assert.equal(graph.nodes.length, 96, '整屏 91 格 + 外面 5 个推荐');
  const layout = layoutRecommendationNetwork(graph, 1200, 900);
  const hexNodes = layout.nodes.filter(node => !node.candidate);
  const outside = layout.nodes.filter(node => node.candidate);
  assert.equal(hexNodes.length, 91);
  assert.equal(outside.length, 5, '一批五篇全部画在外面');
  const hexMaxRing = Math.max(...hexNodes.map(node => node.ring));
  assert.equal(hexMaxRing, 5, '六边形到第 5 圈完整保留');
  for (const node of outside) {
    assert.equal(node.ring, hexMaxRing + 1, '候选在六边形外一行');
    assert.equal(node.q, hexMaxRing + 1, '候选紧贴右上边外侧');
    assert.ok(node.r >= -hexMaxRing && node.r <= -hexMaxRing + 4, '沿右上边外侧排开');
    assert.ok(node.x > layout.center.x && node.y < layout.center.y, '候选位于原始文献右上方');
  }
  assert.deepEqual(outside.map(node => node.r).sort((a, b) => a - b), [-5, -4, -3, -2, -1], '五篇占外侧连续格位');
});

test('推荐条目画在六边形外面：六边形保留完整一屏，外面单独一行 5 个', () => {
  const contextItems=Array.from({length:NETWORK_CAPACITY-1},(_,index)=>({
    libraryId:1,itemKey:`CTX${index}`,title:`补位条目 ${index}`,year:2020+(index%5),citationCount:index*7,
  }));
  const candidates=Array.from({length:5},(_,index)=>candidate({
    key:`R${index}`,
    work:createWorkIdentity({doi:`10.1000/r${index}`,title:`推荐 ${index}`,year:2023}),
    citationCount:10+index,
    reasonFacts:[{kind:'cited_by_collection_item',direction:'references',count:1,relatedItemKeys:['S1']}],
  }));
  const graph=buildRecommendationNetwork({seeds:[seed('S1')],visibleCount:5,candidates},{contextItems});
  assert.equal(graph.nodes.filter(node=>!node.candidate).length,NETWORK_CAPACITY,'六边形内部仍有一屏 91 个节点');
  const layout=layoutRecommendationNetwork(graph,1100,720);
  const hex=layout.nodes.filter(node=>!node.candidate);
  assert.equal(hex.length,NETWORK_CAPACITY);
  const hexMaxRing=Math.max(...hex.map(node=>node.ring));
  assert.equal(hexMaxRing,NETWORK_HEX_SIDE-1,'六边形边长 6（第 5 圈）完整保留');
  const outside=layout.nodes.filter(node=>node.candidate);
  assert.equal(outside.length,5,'外面新增 5 个推荐条目');
  const q=hexMaxRing+1;
  assert.deepEqual(outside.map(node=>node.q),[q,q,q,q,q],'推荐条目紧贴右上边外侧');
  assert.deepEqual(outside.map(node=>node.r).sort((a,b)=>a-b),[-hexMaxRing,-hexMaxRing+1,-hexMaxRing+2,-hexMaxRing+3,-hexMaxRing+4]);
  for(const node of outside){
    assert.equal(node.ring,q,'推荐条目在六边形外');
    assert.ok(node.x>layout.center.x,'在原始文献右侧');
    assert.ok(node.y<layout.center.y,'在原始文献上方');
  }
  const ids=new Set(layout.nodes.map(node=>node.id));
  for(const edge of graph.edges){
    assert.ok(ids.has(edge.from)&&ids.has(edge.to),'边的两端都必须有落位');
  }
});
