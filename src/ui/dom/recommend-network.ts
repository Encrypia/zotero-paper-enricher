import type { DomDocument, DomElement } from './dom-types.js';
import { createElement } from './shared.js';
import { buildRecommendationNetwork, heatScore, layoutRecommendationNetwork, relevanceScore, type NetworkNode } from '../recommend-network.js';
import type { RecommendController } from '../recommend-controller.js';

const SVG='http://www.w3.org/2000/svg';
const count=(n:number|null)=>n===null?'未知':n.toLocaleString();

/** 无 CDN、无额外服务调用；与列表复用同一批真实推荐结果。 */
export function createNetworkView(doc:DomDocument,controller:RecommendController,options:{collections?: readonly {libraryId:number;collectionKey:string;name:string}[]}={}):{render():void;select(id:string|null):void} {
  const host=doc.getElementById('citation-network');
  const detail=doc.getElementById('network-detail');
  const picker=doc.getElementById('network-selection');
  const collections=options.collections??[];
  let activeId:string|null=null;
  const svgElement=(tag:string,attrs:Record<string,string|number>,text?:string):DomElement=>{
    const element=doc.createElementNS?.(SVG,tag) ?? doc.createElement(tag);
    for(const [key,value] of Object.entries(attrs))element.setAttribute(key,String(value));
    if(text!==undefined)element.textContent=text;
    return element;
  };
  const choose=(node:NetworkNode)=>{activeId=node.id;render();};
  const select=(id:string|null)=>{activeId=id;render();};
  function render():void {
    if(!host||!detail)return;
    // 图上只画已选文献 + 当前选中的那一篇候选；其余推荐文献留在右栏列表里。
    const focusKey=activeId?.startsWith('candidate:')?activeId.slice('candidate:'.length):null;
    const graph=buildRecommendationNetwork(controller.state,{focusCandidateKey:focusKey});
    if(!graph.nodes.some(n=>n.id===activeId))activeId=graph.nodes.find(n=>n.selected)?.id??graph.nodes[0]?.id??null;
    const active=graph.nodes.find(n=>n.id===activeId);
    const width=(host as DomElement & {clientWidth?:number}).clientWidth??900;
    const layout=layoutRecommendationNetwork(graph,width);
    host.replaceChildren();detail.replaceChildren();picker?.replaceChildren();
    for(const node of graph.nodes){const option=createElement(doc,'option',{text:`${node.selected?'已选':'候选'} · ${node.year??'年份未知'} · ${node.title}`});option.value=node.id;picker?.append(option);}
    if(picker)picker.value=activeId??'';
    if(!graph.nodes.length){host.append(createElement(doc,'p',{text:'请先选择文献，再发现关联文献。'}));return;}
    const svg=svgElement('svg',{viewBox:`0 0 ${layout.width} ${layout.height}`,width:layout.width,height:layout.height,class:'citation-map',role:'group','aria-label':'引文网络：高被引的已选文献在中心，节点面积为对数缩放的被引量，徽标为关联的已选篇数'});
    const defs=svgElement('defs',{}),marker=svgElement('marker',{id:'network-arrow',viewBox:'0 -4 8 8',refX:7,markerWidth:5,markerHeight:5,orient:'auto'});
    marker.append(svgElement('path',{d:'M0,-3L7,0L0,3',fill:'currentColor'}));defs.append(marker);svg.append(defs);
    const positions=new Map(layout.nodes.map(n=>[n.id,n]));
    const linked=new Set(graph.edges.flatMap(e=>e.from===activeId?[e.to]:e.to===activeId?[e.from]:[]));
    for(const edge of graph.edges){const a=positions.get(edge.from)!,b=positions.get(edge.to)!;
      const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);if(!len)continue;
      const near=edge.from===activeId||edge.to===activeId;
      const path=svgElement('path',{d:`M${a.x+dx/len*(a.radius+2)},${a.y+dy/len*(a.radius+2)} L${b.x-dx/len*(b.radius+5)},${b.y-dy/len*(b.radius+5)}`,class:near?'citation-edge is-connected':'citation-edge','marker-end':'url(#network-arrow)','data-from':edge.from,'data-to':edge.to});svg.append(path);
    }
    for(const node of layout.nodes){const group=svgElement('g',{transform:`translate(${node.x},${node.y})`,class:`paper-node ${node.selected?'is-seed':'is-candidate'}${node.id===activeId?' is-active':''}${linked.has(node.id)?' is-neighbor':''}`,role:'button',tabindex:0,'aria-pressed':String(node.id===activeId),'aria-label':`${node.title}，${node.selected?'已选':'候选'}，${node.year??'年份未知'}，被引 ${count(node.citationCount)}，关联 ${count(node.associationCount)} 篇已选`,'data-node-id':node.id});
      group.append(svgElement('title',{},`${node.title}\n🔥 热度 ${node.heat ?? '未知'} · 🔗 关联度 ${node.relevance ?? '未知'}\n被引 ${count(node.citationCount)} 次 · 关联 ${count(node.associationCount)} 篇已选`));
      group.append(svgElement('circle',{r:node.radius+3,class:'selection-ring'}));
      group.append(svgElement('circle',{r:node.radius,class:`paper-circle${node.citationCount===null?' unknown-count':''}`}));
      group.append(svgElement('circle',{r:Math.max(11,node.radius),fill:'transparent',class:'node-hit'}));
      const bx=node.radius*.8,by=-node.radius*.85,badge=count(node.associationCount),badgeWidth=Math.max(13,badge.length*5+5);
      group.append(svgElement('rect',{x:bx-badgeWidth/2,y:by-6,width:badgeWidth,height:12,rx:6,class:'link-badge'}));
      group.append(svgElement('text',{x:bx,y:by+2.5,'text-anchor':'middle',class:'badge-text'},badge));
      const label=node.work.authors[0]?.split(/\s+/).at(-1)??node.title;
      group.append(svgElement('text',{y:node.radius+9,'text-anchor':'middle'},`${label.slice(0,8)}${label.length>8?'…':''} · ${node.year??'未知'}`));
      group.addEventListener('click',()=>choose(node));group.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();choose(node);}});svg.append(group);
    }
    host.append(svg);
    if(!active)return;
    // 详细信息：与「条目补全」的详情行一致——标题、年份/期刊/被引/关联篇数、作者、DOI、推荐理由、导入。
    detail.append(createElement(doc,'h2',{text:active.title}));
    detail.append(createElement(doc,'p',{text:[
      active.year===null?'年份未知':String(active.year),
      active.work.journal.title,
      `被引 ${count(active.citationCount)}`,
      `🔥 ${heatScore(active.citationCount) ?? '未知'}`,
      `🔗 ${active.selected ? 100 : relevanceScore(active.candidate?.reasonFacts, active.associationCount) ?? '未知'}`,
      `关联 ${count(active.associationCount)} 篇已选文献`,
      active.selected?'已选文献':active.candidate?.statusLabel,
    ].filter(Boolean).join(' · ')}));
    const authors=active.work.authors.join('、');
    if(authors||active.work.doi)detail.append(createElement(doc,'p',{text:[active.work.doi?`DOI: ${active.work.doi}`:null,authors].filter(Boolean).join(' · ')}));
    if(active.candidate){const c=active.candidate;
      detail.append(createElement(doc,'p',{text:c.reasons.join('；')||'暂无可用关系说明'}));
    }
    renderImportActions(active);
  }

  /** 加入文献库 + 收藏夹下拉：都在详情框里，始终可用（库内打开也能直接入文献库）。 */
  function renderImportActions(active: NetworkNode): void {
    const actions = doc.getElementById('import-actions');
    if (!actions) return;
    actions.replaceChildren();
    const candidate = active.candidate;
    if (!candidate) return;
    const imported = controller.state.importedKeys.includes(candidate.key);
    const blocked = imported || candidate.status === 'in_current_collection';
    const collectionPicker = createElement(doc, 'select', { className: 'import-collection' });
    collectionPicker.setAttribute('aria-label', '选择要加入的收藏夹');
    const none = createElement(doc, 'option', { text: '仅加入文献库' });
    none.value = '';
    collectionPicker.append(none);
    for (const entry of collections) {
      const option = createElement(doc, 'option', { text: entry.name || entry.collectionKey });
      option.value = entry.collectionKey;
      if (controller.state.collection?.collectionKey === entry.collectionKey) option.setAttribute('selected', 'selected');
      collectionPicker.append(option);
    }
    collectionPicker.disabled = blocked;
    const button = createElement(doc, 'button', { text: imported ? '已加入' : '加入文献库' });
    button.disabled = blocked;
    button.addEventListener('click', () => {
      button.disabled = true;
      void controller.importCandidate(candidate.key, { collectionId: collectionPicker.value || null }).finally(() => render());
    });
    actions.append(button, collectionPicker);
  }
  picker?.addEventListener('change',()=>{activeId=picker.value;render();});
  return {render,select};
}
