import type { DomDocument, DomElement } from './dom-types.js';
import { createElement } from './shared.js';
import { buildRecommendationNetwork, heatScore, layoutRecommendationNetwork, relevanceScore, type NetworkNode } from '../recommend-network.js';
import type { RecommendController } from '../recommend-controller.js';

const SVG='http://www.w3.org/2000/svg';
const count=(n:number|null)=>n===null?'未知':n.toLocaleString();

/** 无 CDN、无额外服务调用；与列表复用同一批真实推荐结果。 */
export function createNetworkView(
  doc: DomDocument,
  controller: RecommendController,
  options: {
    /** 可写入的文库列表；默认选中当前文库。 */
    libraries?: readonly { libraryId: number; name: string }[];
    /** 打开窗口时所在的文库（默认目标）。 */
    currentLibraryId?: number | null;
    /** 网络里选中节点变化时回调（右栏卡片据此高亮）。 */
    onSelect?: (id: string | null) => void;
  } = {},
): { render(): void; select(id: string | null): void } {
  const host = doc.getElementById('citation-network');
  const detail = doc.getElementById('network-detail');
  const picker = doc.getElementById('network-selection');
  const libraries = options.libraries ?? [];
  /** 导入目标文库；undefined 表示还没选，用当前文库。 */
  let targetLibrary: number | null | undefined;
  let pickerOpen = false;
  const defaultLibraryId = (): number | null =>
    controller.state.collection?.libraryId ?? options.currentLibraryId ?? libraries[0]?.libraryId ?? null;
  let activeId:string|null=null;
  const svgElement=(tag:string,attrs:Record<string,string|number>,text?:string):DomElement=>{
    const element=doc.createElementNS?.(SVG,tag) ?? doc.createElement(tag);
    for(const [key,value] of Object.entries(attrs))element.setAttribute(key,String(value));
    if(text!==undefined)element.textContent=text;
    return element;
  };
  const choose=(node:NetworkNode)=>{activeId=node.id;options.onSelect?.(activeId);render();};
  const select=(id:string|null)=>{activeId=id;options.onSelect?.(activeId);render();};
  function render():void {
    if(!host||!detail)return;
    // 默认选中第一篇推荐文献：这样一打开就能在详情里看到「加入文献库」。
    if(!activeId&&controller.state.candidates.length){const first=controller.state.candidates[0];if(first){activeId=`candidate:${first.key}`;options.onSelect?.(activeId);}}
    // 图上只画已选文献 + 当前选中的那一篇候选；其余推荐文献留在右栏列表里。
    const focusKey=activeId?.startsWith('candidate:')?activeId.slice('candidate:'.length):null;
    const graph=buildRecommendationNetwork(controller.state,{focusCandidateKey:focusKey});
    if(!graph.nodes.some(n=>n.id===activeId))activeId=graph.nodes.find(n=>!n.selected)?.id??graph.nodes.find(n=>n.selected)?.id??graph.nodes[0]?.id??null;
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
    for(const node of layout.nodes){const group=svgElement('g',{transform:`translate(${node.x},${node.y})`,class:`paper-node ${node.selected?'is-seed':node.hot?'is-hot':'is-candidate'}${node.id===activeId?' is-active':''}${linked.has(node.id)?' is-neighbor':''}`,role:'button',tabindex:0,'aria-pressed':String(node.id===activeId),'aria-label':`${node.title}，${node.selected?'已选':node.hot?'热门期刊候选':'候选'}，${node.year??'年份未知'}，被引 ${count(node.citationCount)}，关联 ${count(node.associationCount)} 篇已选`,'data-node-id':node.id});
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

  /** 加入文献库 + 文献库下拉：都在详情框里，始终可用（库内打开也能直接入文献库）。 */
  function renderImportActions(active: NetworkNode): void {
    const actions = doc.getElementById('import-actions');
    if (!actions) return;
    actions.replaceChildren();
    const candidate = active.candidate;
    if (!candidate) return;
    const imported = controller.state.importedKeys.includes(candidate.key);
    const blocked = imported || candidate.status === 'in_current_collection';
    if (targetLibrary === undefined) targetLibrary = defaultLibraryId();
    const button = createElement(doc, 'button', { text: imported ? '已加入' : '加入文献库' });
    button.disabled = blocked;
    button.addEventListener('click', () => {
      button.disabled = true;
      void controller.importCandidate(candidate.key, { libraryId: targetLibrary ?? null, collectionId: null }).finally(() => render());
    });
    actions.append(button);

    // 文献库下拉：向上弹出，避免贴窗口底部被裁掉；选项用普通元素，样式完全可控。
    const picker = createElement(doc, 'div', { className: 'library-picker' });
    const choices = libraryChoices();
    const current = choices.find(entry => entry.libraryId === targetLibrary) ?? choices[0];
    if (current) targetLibrary = current.libraryId;
    const trigger = createElement(doc, 'button', { className: 'library-trigger', text: `${current?.name ?? '当前文献库'} ▾` });
    trigger.setAttribute('type', 'button');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', String(pickerOpen));
    trigger.disabled = blocked;
    trigger.addEventListener('click', () => { pickerOpen = !pickerOpen; render(); });
    const popup = createElement(doc, 'div', { className: `library-popup${pickerOpen ? ' is-open' : ''}` });
    popup.setAttribute('role', 'listbox');
    popup.hidden = !pickerOpen;
    for (const entry of choices) {
      const selectedOption = entry.libraryId === targetLibrary;
      const option = createElement(doc, 'div', { className: `library-item${selectedOption ? ' is-selected' : ''}`, text: entry.name });
      option.setAttribute('role', 'option');
      option.setAttribute('tabindex', '0');
      option.setAttribute('aria-selected', String(selectedOption));
      option.setAttribute('data-library-id', String(entry.libraryId));
      const choose = (): void => { targetLibrary = entry.libraryId; pickerOpen = false; render(); };
      option.addEventListener('click', choose);
      option.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault?.();
        choose();
      });
      popup.append(option);
    }
    picker.append(trigger, popup);
    actions.append(picker);
  }

  /** 文库列表兜底：接线层没给列表时，至少给出「当前文献库」一项，避免下拉是空的。 */
  function libraryChoices(): Array<{ libraryId: number | null; name: string }> {
    if (libraries.length) return libraries.map(entry => ({ libraryId: entry.libraryId, name: entry.name }));
    const fallback = defaultLibraryId();
    return [{ libraryId: fallback, name: '当前文献库' }];
  }
  picker?.addEventListener('change',()=>{activeId=picker.value;render();});
  return {render,select};
}
