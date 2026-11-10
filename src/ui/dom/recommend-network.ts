import type { DomDocument, DomElement } from './dom-types.js';
import { createElement } from './shared.js';
import { buildRecommendationNetwork, layoutRecommendationNetwork, type NetworkNode } from '../recommend-network.js';
import type { RecommendController } from '../recommend-controller.js';

const SVG='http://www.w3.org/2000/svg';
const count=(n:number|null)=>n===null?'未知':n.toLocaleString();

/** 无 CDN、无额外服务调用；与列表复用同一批真实推荐结果。 */
export function createNetworkView(doc:DomDocument,controller:RecommendController):{render():void;select(id:string|null):void} {
  const host=doc.getElementById('citation-network');
  const detail=doc.getElementById('network-detail');
  const picker=doc.getElementById('network-selection');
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
    const graph=buildRecommendationNetwork(controller.state);
    if(!graph.nodes.some(n=>n.id===activeId))activeId=graph.nodes.find(n=>!n.selected)?.id??graph.nodes[0]?.id??null;
    const active=graph.nodes.find(n=>n.id===activeId);
    const width=(host as DomElement & {clientWidth?:number}).clientWidth??900;
    const layout=layoutRecommendationNetwork(graph,width);
    host.replaceChildren();detail.replaceChildren();picker?.replaceChildren();
    for(const node of graph.nodes){const option=createElement(doc,'option',{text:`${node.selected?'已选':'候选'} · ${node.year??'年份未知'} · ${node.title}`});option.value=node.id;picker?.append(option);}
    if(picker)picker.value=activeId??'';
    if(!graph.nodes.length){host.append(createElement(doc,'p',{text:'请先选择文献，再发现关联文献。'}));return;}
    const svg=svgElement('svg',{viewBox:`0 0 ${layout.width} ${layout.height}`,width:layout.width,height:layout.height,class:'citation-map',role:'group','aria-label':'引文网络：横轴年份，节点面积为对数缩放的被引量，徽标为关联的已选篇数'});
    const defs=svgElement('defs',{}),marker=svgElement('marker',{id:'network-arrow',viewBox:'0 -4 8 8',refX:7,markerWidth:7,markerHeight:7,orient:'auto'});
    marker.append(svgElement('path',{d:'M0,-3L7,0L0,3',fill:'currentColor'}));defs.append(marker);svg.append(defs);
    const axisY=layout.height-46;
    for(const tick of layout.ticks){svg.append(svgElement('line',{x1:tick.x,x2:tick.x,y1:30,y2:axisY,class:'year-grid'}));svg.append(svgElement('text',{x:tick.x,y:axisY+20,'text-anchor':'middle'},String(tick.year)));}
    if(layout.unknownX!==null)svg.append(svgElement('text',{x:layout.unknownX,y:axisY+20,'text-anchor':'middle'},'年份未知'));
    svg.append(svgElement('text',{x:layout.width/2,y:layout.height-5,'text-anchor':'middle'},'发表年份 →'));
    const positions=new Map(layout.nodes.map(n=>[n.id,n]));
    const linked=new Set(graph.edges.flatMap(e=>e.from===activeId?[e.to]:e.to===activeId?[e.from]:[]));
    for(const edge of graph.edges){const a=positions.get(edge.from)!,b=positions.get(edge.to)!;
      const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);if(!len)continue;
      const near=edge.from===activeId||edge.to===activeId;
      const path=svgElement('path',{d:`M${a.x+dx/len*(a.radius+5)},${a.y+dy/len*(a.radius+5)} L${b.x-dx/len*(b.radius+10)},${b.y-dy/len*(b.radius+10)}`,class:near?'citation-edge is-connected':'citation-edge','marker-end':'url(#network-arrow)','data-from':edge.from,'data-to':edge.to});svg.append(path);
    }
    for(const node of layout.nodes){const group=svgElement('g',{transform:`translate(${node.x},${node.y})`,class:`paper-node ${node.selected?'is-seed':'is-candidate'}${node.id===activeId?' is-active':''}${linked.has(node.id)?' is-neighbor':''}`,role:'button',tabindex:0,'aria-pressed':String(node.id===activeId),'aria-label':`${node.title}，${node.selected?'已选':'候选'}，${node.year??'年份未知'}，被引 ${count(node.citationCount)}，关联 ${count(node.associationCount)} 篇已选`,'data-node-id':node.id});
      group.append(svgElement('title',{},`${node.title}\n被引 ${count(node.citationCount)} 次 · 关联 ${count(node.associationCount)} 篇已选`));
      group.append(svgElement('circle',{r:node.radius+6,class:'selection-ring'}));
      group.append(svgElement('circle',{r:node.radius,class:`paper-circle${node.citationCount===null?' unknown-count':''}`}));
      group.append(svgElement('circle',{r:Math.max(22,node.radius),fill:'transparent',class:'node-hit'}));
      const bx=node.radius*.75,by=-node.radius*.8,badge=count(node.associationCount),badgeWidth=Math.max(26,badge.length*9+10);
      group.append(svgElement('rect',{x:bx-badgeWidth/2,y:by-11,width:badgeWidth,height:22,rx:11,class:'link-badge'}));
      group.append(svgElement('text',{x:bx,y:by+4,'text-anchor':'middle',class:'badge-text'},badge));
      const label=node.work.authors[0]?.split(/\s+/).at(-1)??node.title;
      group.append(svgElement('text',{y:node.radius+23,'text-anchor':'middle'},`${label.slice(0,8)}${label.length>8?'…':''} · ${node.year??'未知'}`));
      group.addEventListener('click',()=>choose(node));group.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();choose(node);}});svg.append(group);
    }
    host.append(svg);
    const note=doc.getElementById('network-coverage');
    if(note)note.textContent=`仅显示已加载数据中核实的引用关系；候选之间的关系未扩展，纵向不表示数值。${graph.unresolvedFacts?` ${graph.unresolvedFacts} 条事实缺少明确端点或方向，未画线。`:''} 徽标只计算与已选文献的直接关联，不含自身；被引量未知时显示固定大小的虚线节点。`;
    if(!active)return;
    detail.append(createElement(doc,'p',{text:active.selected?'● 已选文献':`○ 候选文献 · ${active.candidate?.statusLabel??''}`,className:'network-kind'}));
    detail.append(createElement(doc,'h2',{text:active.title}));
    detail.append(createElement(doc,'p',{text:`${active.year??'年份未知'} · 被引 ${count(active.citationCount)} 次 · 关联 ${count(active.associationCount)} 篇已选文献`}));
    detail.append(createElement(doc,'p',{text:[active.work.authors.join('、'),active.work.journal.title,active.work.doi?`DOI: ${active.work.doi}`:null].filter(Boolean).join(' · ')}));
    const source=active.seed?.citationSource;
    if(active.seed)detail.append(createElement(doc,'p',{text:`被引来源：${source??'未知'} · 更新：${active.seed.citationFetchedAt??'未知'}`}));
    if(active.candidate){const c=active.candidate;
      detail.append(createElement(doc,'p',{text:c.reasons.join('；')||'暂无可用关系说明'}));
      detail.append(createElement(doc,'p',{text:[...c.coverage,...c.missing,`推荐结果时间：${c.provenance?.fetchedAt??'未知'}`].join('；'),className:'muted'}));
      const imported=controller.state.importedKeys.includes(c.key);
      const button=createElement(doc,'button',{text:imported?'已加入收藏夹':'加入当前收藏夹'});
      button.disabled=imported||c.status==='in_current_collection'||!controller.state.collection;
      button.addEventListener('click',()=>{button.disabled=true;void controller.importCandidate(c.key).finally(()=>render());});detail.append(button);
    }
    const relationTitle=createElement(doc,'h3',{text:'直接引用关系'});detail.append(relationTitle);
    const related=graph.edges.filter(e=>e.from===active.id||e.to===active.id);
    if(!related.length)detail.append(createElement(doc,'p',{text:'当前已加载数据中暂无可绘制的直接关系。'}));
    for(const edge of related){const target=graph.nodes.find(n=>n.id===(edge.from===active.id?edge.to:edge.from))!;
      const button=createElement(doc,'button',{text:`${edge.from===active.id?'引用 →':'被引用于 ←'} ${target.title}`,className:'relation-button'});
      button.addEventListener('click',()=>choose(target));detail.append(button);}
  }
  picker?.addEventListener('change',()=>{activeId=picker.value;render();});
  return {render,select};
}
