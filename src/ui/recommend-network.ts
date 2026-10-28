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
export function buildRecommendationNetwork(state: Pick<RecommendWindowState, 'seeds'|'candidates'|'visibleCount'>): RecommendationNetwork {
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
  return count===null ? 12 : Math.sqrt(100 + Math.min(Math.log1p(Math.max(0,count))/Math.log1p(10000),1)*800);
}
export interface PositionedNode extends NetworkNode { x:number; y:number; radius:number }
export interface NetworkLayout { nodes:PositionedNode[]; width:number; height:number; ticks:{year:number;x:number}[]; unknownX:number|null }
export function layoutRecommendationNetwork(graph:RecommendationNetwork, availableWidth:number):NetworkLayout {
  const width=Math.max(640,availableWidth),left=70,right=width-80;
  const years=graph.nodes.flatMap(n=>n.year===null?[]:[n.year]);
  const min=years.length?Math.min(...years):null,max=years.length?Math.max(...years):null;
  const hasUnknown=graph.nodes.some(n=>n.year===null),unknownX=hasUnknown?right:null;
  const end=hasUnknown?right-155:right;
  const x=(year:number)=>min===max?(left+end)/2:left+(year-min!)/(max!-min!)*(end-left);
  const rows:number[][]=[];
  const nodes=[...graph.nodes].sort((a,b)=>(a.year??Infinity)-(b.year??Infinity)||a.id.localeCompare(b.id)).map(n=>{
    const nx=n.year===null?unknownX!:x(n.year);
    let row=rows.findIndex(values=>values.every(value=>Math.abs(value-nx)>=150));
    if(row<0){row=rows.length;rows.push([]);} rows[row]!.push(nx);
    return {...n,x:nx,y:70+row*112,radius:citationRadius(n.citationCount)};
  });
  const ticks:{year:number;x:number}[]=[];
  if(min!==null&&max!==null){const step=Math.max(1,Math.ceil((max-min)/Math.max(1,Math.floor((end-left)/95))));
    for(let year=min;year<=max;year+=step)ticks.push({year,x:x(year)});
    if(ticks.at(-1)?.year!==max){if(ticks.length>1&&x(max)-ticks.at(-1)!.x<60)ticks.pop();ticks.push({year:max,x:x(max)});}}
  return {nodes,width,height:Math.max(380,rows.length*112+100),ticks,unknownX};
}
