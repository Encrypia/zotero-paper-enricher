import type { DomDocument, DomElement } from './dom-types.js';
import { createElement } from './shared.js';
import { buildRecommendationNetwork, heatScore, layoutRecommendationNetwork, relevanceScore, NETWORK_LABEL_OFFSET, type NetworkNode } from '../recommend-network.js';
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
    /** 可写入的收藏夹列表（含子收藏夹）；默认选中打开窗口时所在的收藏夹。 */
    collections?: readonly { libraryId: number; collectionKey: string; name: string; parentKey?: string | null }[];
    /** 打开窗口时所在的文库（默认目标）。 */
    /** 库内条目：把网络补满一屏（年份优先），而不是只画种子。 */
    networkItems?: readonly { libraryId: number; itemKey: string; title: string; year: number | null; citationCount?: number | null; authors?: string[]; journal?: string | null; doi?: string | null }[];
    currentLibraryId?: number | null;
    /** 网络里选中节点变化时回调（右栏卡片据此高亮）。 */
    onSelect?: (id: string | null) => void;
  } = {},
): { render(): void; select(id: string | null): void } {
  const host = doc.getElementById('citation-network');
  const detail = doc.getElementById('network-detail');
  const picker = doc.getElementById('network-selection');
  const libraries = options.libraries ?? [];
  const collections = options.collections ?? [];
  /** 导入目标：文库必选，收藏夹可选（null = 只入库）。undefined 表示还没手动选过。 */
  let target: { libraryId: number | null; collectionKey: string | null } | undefined;
  let pickerOpen = false;
  /** 已收起的分支（`library:<id>` 或收藏夹 key）。 */
  const collapsed = new Set<string>();
  let collapsedReady = false;
  const defaultLibraryId = (): number | null =>
    controller.state.collection?.libraryId ?? options.currentLibraryId ?? libraries[0]?.libraryId ?? null;
  let activeId:string|null=null;
  let pinnedWidth=0,pinnedHeight=0;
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
    // 六边形里只画最重要的 61 篇种子（4 圈蜂窝正好 61 格）；其余库内条目不再补位。
    const displaySeeds = controller.state.networkSeeds?.length ? controller.state.networkSeeds : controller.state.seeds;
    const graph=buildRecommendationNetwork({...controller.state, seeds: displaySeeds}, {contextItems: options.networkItems, maxNodes: 61});
    if(!graph.nodes.some(n=>n.id===activeId))activeId=graph.nodes.find(n=>!n.selected)?.id??graph.nodes.find(n=>n.selected)?.id??graph.nodes[0]?.id??null;
    const active=graph.nodes.find(n=>n.id===activeId);
    const sized=host as DomElement & {clientWidth?:number; clientHeight?:number};
    // 尺寸只在首次有效测量时锁定：点击节点/详情变化引起的容器抖动不再改变画布大小。
    const measuredWidth=Number(sized.clientWidth??0), measuredHeight=Number(sized.clientHeight??0);
    // 只在首帧量不到尺寸时用上次值兜底；一旦容器有真实尺寸就跟随它，避免锁死成小画布。
    if(measuredWidth>120) pinnedWidth=measuredWidth;
    if(measuredHeight>120) pinnedHeight=measuredHeight;
    const width=pinnedWidth||900;
    const layout=layoutRecommendationNetwork(graph,width,pinnedHeight||undefined);
    host.replaceChildren();detail.replaceChildren();picker?.replaceChildren();
    const seedStats = controller.state.seedStats;
    if (seedStats && seedStats.total > 0) {
      const badge = createElement(doc, 'div', { className: 'network-stats' });
      badge.textContent = `有效条目 ${seedStats.valid}/${seedStats.total}`;
      badge.setAttribute(
        'title',
        seedStats.valid === seedStats.total
          ? '所有选中条目都可用于引文网络'
          : `有 ${seedStats.total - seedStats.valid} 篇条目信息不全，已忽略；建议先用「条目信息补全」再使用引文网络`,
      );
      host.append(badge);
    }
    for(const node of graph.nodes){const option=createElement(doc,'option',{text:`${node.selected?'已选':'候选'} · ${node.year??'年份未知'} · ${node.title}`});option.value=node.id;picker?.append(option);}
    if(picker)picker.value=activeId??'';
    if(!graph.nodes.length){host.append(createElement(doc,'p',{text:'请先选择文献，再发现关联文献。'}));return;}
    const svg=svgElement('svg',{viewBox:`0 0 ${layout.width} ${layout.height}`,width:layout.width,height:layout.height,class:'citation-map',role:'group',style:'display:block','aria-label':'引文网络：高被引的已选文献在中心，节点面积为对数缩放的被引量，徽标为关联的已选篇数'});
    const defs=svgElement('defs',{}),marker=svgElement('marker',{id:'network-arrow',viewBox:'0 -4 8 8',refX:7,markerWidth:5,markerHeight:5,orient:'auto'});
    marker.append(svgElement('path',{d:'M0,-3L7,0L0,3',fill:'currentColor'}));defs.append(marker);svg.append(defs);
    const positions=new Map(layout.nodes.map(n=>[n.id,n]));
    const linked=new Set(graph.edges.flatMap(e=>e.from===activeId?[e.to]:e.to===activeId?[e.from]:[]));
    for(const edge of graph.edges){
      // 端点可能因为容量上限没有落位：跳过这条边，绝不能让绘制抛错把整张图与右侧列表一起清空。
      const a=positions.get(edge.from),b=positions.get(edge.to);if(!a||!b)continue;
      const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);if(!len)continue;
      const near=edge.from===activeId||edge.to===activeId;
      const path=svgElement('path',{d:`M${a.x+dx/len*(a.radius+2)},${a.y+dy/len*(a.radius+2)} L${b.x-dx/len*(b.radius+5)},${b.y-dy/len*(b.radius+5)}`,class:near?'citation-edge is-connected':'citation-edge','marker-end':'url(#network-arrow)','data-from':edge.from,'data-to':edge.to});svg.append(path);
    }
    for(const node of layout.nodes){const group=svgElement('g',{transform:`translate(${node.x},${node.y})`,// 六边形内统一 is-seed；只有外置候选行用 is-candidate / is-hot。
    class:`paper-node ${node.candidate?(node.hot?'is-hot':'is-candidate'):'is-seed'}${node.id===activeId?' is-active':''}${linked.has(node.id)?' is-neighbor':''}`,role:'button',tabindex:0,'aria-pressed':String(node.id===activeId),'aria-label':`${node.title}，${node.selected?'已选':node.hot?'热门期刊候选':'候选'}，${node.year??'年份未知'}，被引 ${count(node.citationCount)}，关联 ${count(node.associationCount)} 篇已选`,'data-node-id':node.id});
      group.append(svgElement('title',{},`${node.title}\n🔥 热度 ${node.heat ?? '未知'} · 🔗 关联度 ${node.relevance ?? '未知'}\n被引 ${count(node.citationCount)} 次 · 关联 ${count(node.associationCount)} 篇已选`));
      group.append(svgElement('circle',{r:node.radius+3,class:'selection-ring'}));
      const heatValue=typeof node.heat==='number'?Math.max(0,Math.min(100,node.heat)):null;
      // 热度 0→100 对应色相 220°(蓝) → 0°(红)；未知热度用中性灰。
      const nodeColor=heatValue===null?'GrayText':`hsl(${Math.round(220-(220*heatValue)/100)} 75% 55%)`;
      const nodeStroke=heatValue===null?'GrayText':`hsl(${Math.round(220-(220*heatValue)/100)} 80% 40%)`;
      group.append(svgElement('circle',{r:node.radius,class:`paper-circle${node.citationCount===null&&!node.context?' unknown-count':''}`,style:`fill:${nodeColor};stroke:${nodeStroke}`}));
      group.append(svgElement('circle',{r:Math.max(11,node.radius),fill:'transparent',class:'node-hit'}));
      // 补位条目没有“关联已选篇数”，不画 0 徽标；种子/候选保留。
      if(!node.context){const bx=node.radius*.8,by=-node.radius*.85,badge=count(node.associationCount),badgeWidth=Math.max(13,badge.length*5+5);
      group.append(svgElement('rect',{x:bx-badgeWidth/2,y:by-6,width:badgeWidth,height:12,rx:6,class:'link-badge'}));
      group.append(svgElement('text',{x:bx,y:by+2.5,'text-anchor':'middle',class:'badge-text'},badge));}
      const label=node.work.authors[0]?.split(/\s+/).at(-1)??node.title;
      group.append(svgElement('text',{y:node.radius+NETWORK_LABEL_OFFSET,'text-anchor':'middle'},`${label.slice(0,8)}${label.length>8?'…':''} · ${node.year??'未知'}${node.candidate&&!node.selected?(node.heat==null?' · 热度未知':` · 🔥${node.heat}`):''}`));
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

  /** 加入文献库 / 收藏夹：都在详情框里，始终可用（库内打开也能直接入文献库）。 */
  function renderImportActions(active: NetworkNode): void {
    const actions = doc.getElementById('import-actions');
    if (!actions) return;
    actions.replaceChildren();
    const candidate = active.candidate;
    if (!candidate) return;
    const imported = controller.state.importedKeys.includes(candidate.key);
    const blocked = imported || candidate.status === 'in_current_collection';
    if (target === undefined) target = defaultTarget();
    const current = target;
    const button = createElement(doc, 'button', { text: imported ? '已加入' : '加入文献库' });
    button.disabled = blocked;
    button.addEventListener('click', () => {
      button.disabled = true;
      void controller.importCandidate(candidate.key, {
        libraryId: current?.libraryId ?? null,
        collectionId: current?.collectionKey ?? null,
      }).finally(() => render());
    });
    actions.append(button);

    // 目标下拉：文库 + 全部收藏夹，向上弹出，默认停在当前收藏夹。
    const picker = createElement(doc, 'div', { className: 'library-picker' });
    const choices = targetChoices();
    const selected = choices.find(choice => matchesTarget(choice, current)) ?? choices[0];
    if (selected) target = { libraryId: selected.libraryId, collectionKey: selected.collectionKey };
    const trigger = createElement(doc, 'button', {
      className: 'library-trigger',
      text: `${selected?.label ?? '当前文献库'} ▾`,
      title: selected?.label ?? '选择要加入的文库或收藏夹',
    });
    trigger.setAttribute('type', 'button');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', String(pickerOpen));
    trigger.disabled = blocked;
    trigger.addEventListener('click', () => { pickerOpen = !pickerOpen; render(); });
    const popup = createElement(doc, 'div', { className: `library-popup${pickerOpen ? ' is-open' : ''}` });
    popup.setAttribute('role', 'listbox');
    popup.hidden = !pickerOpen;
    // ?????????????????????????
    if (!collapsedReady) {
      collapsedReady = true;
      // 默认只展开「当前目标所在的一条路」：当前文库 + 当前收藏夹的祖先链。
      const keepOpen = new Set<string>(['library:' + String(current?.libraryId ?? '')]);
      let cursorKey = current?.collectionKey ?? null;
      while (cursorKey) {
        keepOpen.add(cursorKey);
        const parent = collections.find(entry => entry.collectionKey === cursorKey)?.parentKey ?? null;
        cursorKey = parent;
      }
      for (const entry of collections) {
        const branch = entry.collectionKey;
        if (!keepOpen.has(branch)) continue;
        const kids = collections.filter(child => child.parentKey === branch);
        if (!kids.length) continue;
        // 父收藏夹默认展开；其余层级收起。
      }
      for (const library of libraries) {
        if (`library:${library.libraryId}` !== `library:${String(current?.libraryId ?? '')}`) collapsed.add(`library:${library.libraryId}`);
      }
      for (const entry of collections) {
        const isOnPath = keepOpen.has(entry.collectionKey);
        const hasKids = collections.some(child => child.parentKey === entry.collectionKey);
        if (hasKids && !isOnPath) collapsed.add(entry.collectionKey);
      }
    }
    for (const choice of choices) {
      const branchId = choice.kind === 'library' ? `library:${choice.libraryId}` : choice.collectionKey!;
      // ??????????????
      let ancestor: string | null = choice.kind === 'library' ? null : (choice.parentKey ?? `library:${choice.libraryId}`);
      let hiddenByParent = false;
      while (ancestor) {
        if (collapsed.has(ancestor)) { hiddenByParent = true; break; }
        const parent = collections.find(entry => entry.collectionKey === ancestor);
        ancestor = parent ? (parent.parentKey ?? `library:${parent.libraryId}`) : (ancestor.startsWith('library:') ? null : `library:${choice.libraryId}`);
      }
      if (hiddenByParent) continue;

      const isSelected = matchesTarget(choice, target);
      const isCollapsed = collapsed.has(branchId);
      const row = createElement(doc, 'div', {
        className: `library-item${isSelected ? ' is-selected' : ''}${choice.kind === 'collection' ? ' is-collection' : ' is-library'}${choice.hasChildren ? ' has-children' : ''}`,
      });
      row.setAttribute('role', 'treeitem');
      row.setAttribute('data-kind', choice.kind);
      row.setAttribute('data-depth', String(choice.depth));
      row.setAttribute('data-library-id', String(choice.libraryId ?? ''));
      if (choice.collectionKey) row.setAttribute('data-collection-key', choice.collectionKey);
      // ??????
      const indent = 6 + choice.depth * 14;
      row.setAttribute('style', `padding-left:${indent}px`);
      if (choice.hasChildren) {
        const toggle = createElement(doc, 'span', {
          className: 'library-toggle',
          text: isCollapsed ? '▸' : '▾',
          title: isCollapsed ? '展开' : '收起',
        });
        toggle.setAttribute('role', 'button');
        toggle.setAttribute('aria-expanded', String(!isCollapsed));
        toggle.addEventListener('click', (event) => {
          event.stopPropagation?.();
          if (collapsed.has(branchId)) collapsed.delete(branchId); else collapsed.add(branchId);
          render();
        });
        row.append(toggle);
      } else {
        const spacer = createElement(doc, 'span', { className: 'library-toggle is-blank', text: '' });
        row.append(spacer);
      }
      row.append(createElement(doc, 'span', { className: 'library-label', text: choice.label, title: choice.label }));
      row.setAttribute('tabindex', '0');
      row.setAttribute('aria-selected', String(isSelected));
      const choose = (): void => {
        target = { libraryId: choice.libraryId, collectionKey: choice.collectionKey };
        // 点有子项的分支：选中它、顺便展开，但**不收起下拉**，方便继续往里挑。
        if (choice.hasChildren) {
          collapsed.delete(branchId);
          render();
          return;
        }
        pickerOpen = false;
        render();
      };
      row.addEventListener('click', choose);
      row.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault?.();
        choose();
      });
      popup.append(row);
    }
    picker.append(trigger, popup);
    actions.append(picker);
  }

  type TargetChoice = {
    kind: 'library' | 'collection';
    libraryId: number | null;
    collectionKey: string | null;
    label: string;
    depth: number;
    parentKey: string | null;
    hasChildren: boolean;
  };

  /** 打开窗口时的目标：优先当前收藏夹，其次当前文库。 */
  function defaultTarget(): { libraryId: number | null; collectionKey: string | null } {
    const collection = controller.state.collection;
    if (collection) return { libraryId: collection.libraryId, collectionKey: collection.collectionKey };
    return { libraryId: defaultLibraryId(), collectionKey: null };
  }

  const matchesTarget = (choice: TargetChoice, current: { libraryId: number | null; collectionKey: string | null } | undefined): boolean =>
    Boolean(current) && choice.libraryId === current!.libraryId && (choice.collectionKey ?? null) === (current!.collectionKey ?? null);

  /**
   * 下拉选项：每个文库一个可折叠的分组，里面按收藏夹的树状结构层层缩进。
   *
   * 之前把所有收藏夹平铺成一列，层级关系丢失；现在每个父收藏夹前面有一个展开/收起按钮。
   */
  function targetChoices(): TargetChoice[] {
    if (!libraries.length && !collections.length) {
      return [{ kind: 'library', libraryId: defaultLibraryId(), collectionKey: null, label: '当前文献库', depth: 0, parentKey: null, hasChildren: false }];
    }
    const choices: TargetChoice[] = [];
    for (const library of libraries) {
      const own = collections.filter(entry => entry.libraryId === library.libraryId);
      choices.push({
        kind: 'library', libraryId: library.libraryId, collectionKey: null,
        label: `文献库：${library.name}`, depth: 0, parentKey: null, hasChildren: own.length > 0,
      });
      const childrenOf = (parentKey: string | null): typeof own =>
        own.filter(entry => (entry.parentKey ?? null) === parentKey);
      const walk = (parentKey: string | null, depth: number): void => {
        for (const entry of childrenOf(parentKey)) {
          const kids = childrenOf(entry.collectionKey);
          choices.push({
            kind: 'collection',
            libraryId: entry.libraryId,
            collectionKey: entry.collectionKey,
            label: entry.name,
            depth,
            parentKey,
            hasChildren: kids.length > 0,
          });
          walk(entry.collectionKey, depth + 1);
        }
      };
      walk(null, 1);
    }
    return choices;
  }
  picker?.addEventListener('change',()=>{activeId=picker.value;render();});
  return {render,select};
}
