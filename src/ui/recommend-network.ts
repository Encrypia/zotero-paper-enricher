import { createWorkIdentity, itemRefKey, type WorkIdentity } from '../contracts/identity.js';
import type { CandidateView, RecommendWindowState, SeedView } from './recommend-controller.js';

export interface NetworkNode {
  id: string;
  title: string;
  work: WorkIdentity;
  year: number | null;
  citationCount: number | null;
  selected: boolean;
  candidate?: CandidateView;
  seed?: SeedView;
  /** 仅计当前已选节点，双向去重；null 表示证据缺失。 */
  associationCount: number | null;
}
export interface NetworkEdge { from: string; to: string }
export interface RecommendationNetwork { nodes: NetworkNode[]; edges: NetworkEdge[]; unresolvedFacts: number }

export function validCount(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
function validYear(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 10000 ? value : null;
}
function identityMatches(a: WorkIdentity, b: WorkIdentity): boolean {
  if (a.item && b.item && itemRefKey(a.item) === itemRefKey(b.item)) return true;
  const doi = (value: string | null) => value?.trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '');
  if (a.doi && b.doi) return doi(a.doi) === doi(b.doi);
  return (['pmid','arxivId','openAlexId','semanticScholarId'] as const).some(key => a[key] && b[key] && a[key] === b[key]);
}

/** 只画有明确端点、方向的引用事实。主题/共享参考文献不能变成直接边。 */
export function buildRecommendationNetwork(
  state: Pick<RecommendWindowState, 'seeds'|'candidates'|'visibleCount'>,
  options: {
    /**
     * 只把这一篇候选画进网络（默认只画已选文献）。
     *
     * 用户要求：推荐文献不要一次性全部摊在图上，只显示当前选中的那一篇。
     * 省略（undefined）= 不限制；null = 一篇候选都不画。
     */
    focusCandidateKey?: string | null;
  } = {},
): RecommendationNetwork {
  const nodes: NetworkNode[] = state.seeds.map(seed => ({
    id: `seed:${itemRefKey(seed.item)}`, title: seed.identity?.title ?? seed.label,
    work: seed.identity ?? createWorkIdentity({item:seed.item,title:seed.label}),
    year: validYear(seed.identity?.year), citationCount: validCount(seed.citationsCount),
    selected:true, seed, associationCount:0,
  }));
  const selectedNodes = [...nodes];
  const edges: NetworkEdge[] = [];
  const seen = new Set<string>();
  let unresolvedFacts = 0;
  const add = (from:string,to:string) => {
    const key=JSON.stringify([from,to]);
    if (from !== to && !seen.has(key)) {seen.add(key);edges.push({from,to});}
  };
  for (const candidate of state.candidates.slice(0,state.visibleCount)) {
    // undefined = 不限制（供直接调用方与测试拿全图）；null = 一篇候选都不画；字符串 = 只画这一篇。
    if (options.focusCandidateKey !== undefined && candidate.key !== options.focusCandidateKey) continue;
    if (selectedNodes.some(seed => identityMatches(seed.work,candidate.work))) continue;
    const node: NetworkNode = {id:`candidate:${candidate.key}`,title:candidate.work.title ?? candidate.key,
      work:candidate.work,year:validYear(candidate.work.year),citationCount:validCount(candidate.citationCount),
      selected:false,candidate,associationCount:0};
    nodes.push(node);
    let missing = candidate.reasonFacts === undefined;
    for (const fact of candidate.reasonFacts ?? []) {
      if (fact.kind !== 'cited_by_collection_item') continue;
      if (!fact.relatedItemKeys.length || !fact.direction) {unresolvedFacts++;missing=true;continue;}
      for (const key of new Set(fact.relatedItemKeys)) {
        const matches=selectedNodes.filter(seed => key===seed.seed!.item.itemKey || key===itemRefKey(seed.seed!.item));
        if (matches.length!==1) {unresolvedFacts++;missing=true;continue;}
        const seed=matches[0]!;
        if(fact.direction==='references')add(seed.id,node.id);else add(node.id,seed.id);
      }
    }
    if(missing)node.associationCount=null;
  }
  // 补上缓存中可核实的种子间关系。未抓取的候选间关系不猜测。
  for(const seed of selectedNodes) for(const edge of seed.seed?.citationEdges ?? []) {
    if(edge.unresolved)continue;
    const from=nodes.filter(n=>identityMatches(n.work,edge.citingWork));
    const to=nodes.filter(n=>identityMatches(n.work,edge.citedWork));
    if(from.length===1 && to.length===1)add(from[0]!.id,to[0]!.id);
  }
  const selectedIds=new Set(selectedNodes.map(n=>n.id));
  for(const node of nodes) {
    if(node.associationCount===null)continue;
    node.associationCount=new Set(edges.flatMap(edge=>edge.from===node.id&&selectedIds.has(edge.to)?[edge.to]:edge.to===node.id&&selectedIds.has(edge.from)?[edge.from]:[])).size;
  }
  return {nodes,edges,unresolvedFacts};
}

export function citationRadius(count: number | null): number {
  // 半径平方与 log(1+被引量) 成线性关系；上下限避免新论文消失或高被引占满。
  // 0.5 倍：节点面积减到四分之一，让密集网状结构能塞下更多篇。
  return count===null ? 6 : Math.sqrt(100 + Math.min(Math.log1p(Math.max(0,count))/Math.log1p(10000),1)*800) / 2;
}

/** 热度：被引量的对数归一，0–100；未知为 null（不冒充 0）。 */
export function heatScore(count: number | null): number | null {
  if (count === null || !Number.isFinite(count) || count < 0) return null;
  return Math.round(Math.min(1, Math.log1p(count) / Math.log1p(1000)) * 100);
}
/**
 * 关联度：直接引用 1.0/条、共享参考文献与共同被引 0.5/条，饱和到 0–100。
 *
 * `associationCount` 不传时用 reasonFacts 里的直接关联条目去重计数（与网络徽标同口径）。
 */
export function relevanceScore(reasons: readonly { kind: string; count: number | null; relatedItemKeys?: readonly string[] }[] | undefined, associationCount?: number | null): number | null {
  if (reasons === undefined && associationCount == null) return null;
  const direct = (reasons ?? []).filter(fact => fact.kind === 'cited_by_collection_item');
  const derived = new Set(direct.flatMap(fact => fact.relatedItemKeys ?? [])).size;
  let weight = Math.max(0, associationCount ?? derived);
  for (const fact of reasons ?? []) {
    if (fact.kind === 'shares_references' || fact.kind === 'co_cited') weight += 0.5 * Math.max(0, fact.count ?? 0);
  }
  return Math.round((weight / (1 + weight)) * 100);
}

export interface PositionedNode extends NetworkNode { x:number; y:number; radius:number; heat:number|null; relevance:number|null }
export interface NetworkLayout { nodes:PositionedNode[]; width:number; height:number; center:{x:number;y:number} }

/**
 * 密集网状布局（不再按发表年份排横轴）。
 *
 * - 圆心是被引次数最高的**已选文献**，其余已选文献紧贴圆心排第一圈；
 * - 候选按关联度（再按热度）由内向外分圈，圈间距离很小，形成密集的放射网状结构；
 * - 每圈内均匀分布并带一点角度偏移，避免同圈节点在一条直线上。
 */
export function layoutRecommendationNetwork(graph:RecommendationNetwork, availableWidth:number):NetworkLayout {
  const width=Math.max(320,availableWidth);
  const positioned = graph.nodes.map(node => ({
    node,
    heat: heatScore(node.citationCount),
    relevance: node.selected ? 100 : relevanceScore(node.candidate?.reasonFacts, node.associationCount),
  }));
  // 已选文献按被引量降序（未知排最后），第一位坐圆心。
  const seeds = positioned.filter(entry => entry.node.selected)
    .sort((a,b)=>(b.node.citationCount ?? -1)-(a.node.citationCount ?? -1) || a.node.id.localeCompare(b.node.id));
  const candidates = positioned.filter(entry => !entry.node.selected)
    .sort((a,b)=>((b.relevance ?? -1)-(a.relevance ?? -1)) || ((b.heat ?? -1)-(a.heat ?? -1)) || a.node.id.localeCompare(b.node.id));
  const center = { x: width / 2, y: 0 };
  const ringGap = 34;
  const placed: PositionedNode[] = [];
  const place = (entry: typeof positioned[number], x: number, y: number): void => {
    placed.push({ ...entry.node, x, y, radius: citationRadius(entry.node.citationCount), heat: entry.heat, relevance: entry.relevance });
  };
  // 第一圈半径：种子较少时更紧，保证「高被引在中间」看得见。
  const seedRing = seeds.length > 1 ? Math.max(16, 12 + seeds.length * 3.2) : 0;
  seeds.forEach((entry, index) => {
    const angle = -Math.PI / 2 + (index / Math.max(1, seeds.length)) * Math.PI * 2;
    const radius = index === 0 ? 0 : seedRing;
    place(entry, center.x + Math.cos(angle) * radius, Math.sin(angle) * radius);
  });
  // 候选按圈填：先估每圈容量，再依次分配。
  let cursor = 0;
  let ring = 0;
  while (cursor < candidates.length) {
    const radius = (seedRing || 24) + ringGap * (ring + 1);
    const capacity = Math.max(6, Math.floor((Math.PI * 2 * radius) / 26));
    const slice = candidates.slice(cursor, cursor + capacity);
    const offset = (ring % 2) * (Math.PI / slice.length);
    slice.forEach((entry, index) => {
      const angle = -Math.PI / 2 + offset + (index / slice.length) * Math.PI * 2;
      place(entry, center.x + Math.cos(angle) * radius, Math.sin(angle) * radius);
    });
    cursor += slice.length;
    ring += 1;
  }
  const half = placed.reduce((max, node) => Math.max(max, Math.abs(node.y) + node.radius + 22), 60);
  const padded = placed.map(node => ({ ...node, y: node.y + half }));
  return { nodes: padded, width, height: Math.max(220, half * 2), center: { x: center.x, y: half } };
}
