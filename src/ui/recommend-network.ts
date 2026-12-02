import { createWorkIdentity, createJournalIdentity, itemRefKey, type WorkIdentity } from '../contracts/identity.js';
import type { CandidateView, RecommendWindowState, SeedView } from './recommend-controller.js';

export interface NetworkNode {
  id: string;
  title: string;
  work: WorkIdentity;
  year: number | null;
  citationCount: number | null;
  /** Top/热门期刊文献：网络里用红色表示，其余用蓝色。 */
  hot: boolean;
  selected: boolean;
  candidate?: CandidateView;
  seed?: SeedView;
  /** 仅计当前已选节点，双向去重；null 表示证据缺失。 */
  associationCount: number | null;
  /** 只为补足一屏而画的库内条目（非种子、非候选）。 */
  context?: boolean;
}
export interface NetworkEdge { from: string; to: string }
export interface RecommendationNetwork { nodes: NetworkNode[]; edges: NetworkEdge[]; unresolvedFacts: number }

/** 蜂窝六边形的边长（每边的格数）。边长 6 = 环 0..5，共 3·6·5+1 = 91 格。 */
export const NETWORK_HEX_SIDE = 6;
/** 一屏蜂窝容量：1+6+12+18+24+30 = 91。 */
export const NETWORK_CAPACITY = 3 * NETWORK_HEX_SIDE * (NETWORK_HEX_SIDE - 1) + 1;
/**
 * 节点下方标签的基线偏移（相对节点半径）与需要预留的总高度。
 *
 * 标签画在 `y = radius + NETWORK_LABEL_OFFSET` 处，字号 6px；布局必须把这段
 * 算进画布高度，否则最外圈节点（尤其是底边）的标签会被 `overflow:hidden` 的容器裁掉。
 */
export const NETWORK_LABEL_OFFSET = 9;
export const NETWORK_LABEL_SPACE = 14;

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
    /** 一屏能放下的节点上限；超出的按“年份新→旧”补齐，不再只画种子。 */
    maxNodes?: number;
    /** 库内条目（已按需要排序前的原始数据）；用于把网络补满一屏。 */
    contextItems?: readonly { libraryId: number; itemKey: string; title: string; year: number | null; citationCount?: number | null; authors?: string[]; journal?: string | null; doi?: string | null }[];
  } = {},
): RecommendationNetwork {
  const nodes: NetworkNode[] = state.seeds.map(seed => ({
    id: `seed:${itemRefKey(seed.item)}`, title: seed.identity?.title ?? seed.label,
    work: seed.identity ?? createWorkIdentity({item:seed.item,title:seed.label}),
    year: validYear(seed.identity?.year), citationCount: validCount(seed.citationsCount),
    hot: false, selected:true, seed, associationCount:0,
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
      // 热门（Top）期刊文献：推荐理由里有 top_journal 就算。
      hot:(candidate.reasonFacts??[]).some(fact=>fact.kind==='top_journal'),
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
  // 一屏容量：种子/候选之后用库内条目补齐，优先年份新的；只画点，不猜关系。
  const capacity = options.maxNodes ?? NETWORK_CAPACITY;
  // 候选占右上边格位（边长 6 时最多 6 格），库内条目只能铺剩下的格子，总节点数仍是一屏容量。
  const candidateDrawn = Math.min(nodes.filter(node => node.candidate).length, NETWORK_HEX_SIDE);
  const libraryCapacity = Math.max(0, capacity - candidateDrawn);
  const libraryCount = nodes.filter(node => !node.candidate).length;
  if (libraryCount < libraryCapacity) {
    const known = new Set(nodes.map(node => node.work.item ? itemRefKey(node.work.item) : node.id));
    const context = [...(options.contextItems ?? [])]
      .filter(entry => !known.has(itemRefKey({ libraryId: entry.libraryId, itemKey: entry.itemKey })))
      .sort((a, b) => ((b.citationCount ?? -1) - (a.citationCount ?? -1)) || ((b.year ?? -1) - (a.year ?? -1)))
      .slice(0, libraryCapacity - libraryCount);
    for (const entry of context) {
      nodes.push({
        id: `context:${itemRefKey({ libraryId: entry.libraryId, itemKey: entry.itemKey })}`,
        title: entry.title || entry.itemKey,
        // 与种子/候选完全相同的身份结构：item + 标题 + 作者 + 年份 + 期刊 + DOI。
        work: createWorkIdentity({
          item: { libraryId: entry.libraryId, itemKey: entry.itemKey },
          title: entry.title || null,
          authors: entry.authors ?? [],
          year: validYear(entry.year),
          doi: entry.doi ?? null,
          journal: createJournalIdentity({ title: entry.journal ?? null }),
        }),
        year: validYear(entry.year), citationCount: validCount(entry.citationCount ?? null), hot: false, selected: false, associationCount: 0, context: true,
      });
    }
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

export interface PositionedNode extends NetworkNode { x:number; y:number; radius:number; heat:number|null; relevance:number|null; ring:number; q:number; r:number }
export interface NetworkLayout { nodes:PositionedNode[]; width:number; height:number; center:{x:number;y:number} }

/** 蜂窝网格的一个格位（轴向坐标 q/r）；ring 是离中心的层数。 */
export interface HexSlot { q:number; r:number; ring:number; angle:number }

/**
 * 蜂窝（六边形）网格格位，按层由内向外排列。
 *
 * 第 0 层 1 个、第 1 层 6 个、第 2 层 12 个……每层内按极角排序，
 * 这样按重要程度依次落位时，最重要的在中心，其余沿六边形层层展开。
 */
export function hexSlots(count: number): HexSlot[] {
  const slots: HexSlot[] = [];
  for (let ring = 0; slots.length < count && ring < 128; ring += 1) {
    const layer: HexSlot[] = [];
    for (let q = -ring; q <= ring; q += 1) {
      for (let r = -ring; r <= ring; r += 1) {
        // 六边形距离 = max(|q|,|r|,|q+r|)；等于 ring 的才属于当前层。
        if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) !== ring) continue;
        layer.push({ q, r, ring, angle: Math.atan2((r * Math.sqrt(3)) / 2, q + r / 2) });
      }
    }
    layer.sort((a, b) => a.angle - b.angle || a.q - b.q || a.r - b.r);
    slots.push(...layer);
  }
  return slots.slice(0, count);
}

/** 轴向坐标 → 像素坐标（尖角朝上的蜂窝）。 */
function hexToPixel(slot: HexSlot, spacing: number): { x: number; y: number } {
  return { x: spacing * (slot.q + slot.r / 2), y: spacing * ((slot.r * Math.sqrt(3)) / 2) };
}

/**
 * 蜂窝状布局：按重要程度由中心向外层层展开。
 *
 * 重要程度：已选文献按被引量降序（未知排后面），其后是本次选中的候选（按关联度、热度）。
 * 每个节点占一个蜂窝格位，所以任意两点的间距一致，形成等距的六边形蜂窝，
 * 不再出现「一篇在圆心、其余挤成一圈」的放射图。格位间距为「2×最大半径 + 8px」的 1.5 倍。
 */
export function layoutRecommendationNetwork(graph:RecommendationNetwork, availableWidth:number, availableHeight?:number):NetworkLayout {
  const width=Math.max(320,availableWidth);
  const boxHeight=Number.isFinite(availableHeight) && (availableHeight??0) > 0 ? Math.max(220, Math.floor(availableHeight!)) : null;
  const positioned = graph.nodes.map(node => ({
    node,
    heat: heatScore(node.citationCount),
    relevance: node.selected ? 100 : relevanceScore(node.candidate?.reasonFacts, node.associationCount),
  }));
  const ordered = [...positioned].sort((a, b) => {
    // 已选文献优先（它们在图上承担骨架），组内按被引量，再按关联度、热度。
    const selected = Number(b.node.selected) - Number(a.node.selected);
    if (selected !== 0) return selected;
    if (a.node.selected) {
      const cited = (b.node.citationCount ?? -1) - (a.node.citationCount ?? -1);
      if (cited !== 0) return cited;
    } else {
      const relevance = (b.relevance ?? -1) - (a.relevance ?? -1);
      if (relevance !== 0) return relevance;
      const heat = (b.heat ?? -1) - (a.heat ?? -1);
      if (heat !== 0) return heat;
    }
    return a.node.id.localeCompare(b.node.id);
  });
  const count = ordered.length;
  if (!count) return { nodes: [], width, height: 220, center: { x: width / 2, y: 110 } };
  // 候选不再排在六边形外：一批候选同时画在**右上边**上，与边长 6 的蜂窝网格严格对齐。
  // 右上边 = 第 maxRing 圈的 q=maxRing、r 从 -maxRing 到 0 的那一排格位（边长 6 时 6 格）。
  const candidateEntries = ordered.filter(entry => entry.node.candidate && !entry.node.selected);
  const hexEntries = ordered.filter(entry => !(entry.node.candidate && !entry.node.selected));
  // 库内条目按蜂窝铺开；候选要占右上边，所以环数至少能放下这批候选（最多到边长-1=5）。
  const slotsForTotal = hexSlots(Math.max(1, Math.min(NETWORK_CAPACITY, hexEntries.length + candidateEntries.length)));
  const libraryRing = slotsForTotal.length ? Math.max(...slotsForTotal.map(slot => slot.ring)) : 0;
  const candidateRing = Math.min(NETWORK_HEX_SIDE - 1, Math.max(0, candidateEntries.length - 1));
  const maxRing = Math.max(libraryRing, candidateRing);
  const edgeSlots: HexSlot[] = [];
  for (let r = -maxRing; r <= 0; r += 1) edgeSlots.push({ q: maxRing, r, ring: maxRing, angle: 0 });
  // 右上边最多放 NETWORK_HEX_SIDE 个候选；放不下的候选仍然要画进蜂窝，
  // 否则「有节点、有边，却没有落位」会让绘制阶段找不到端点而抛错（整张图与右侧列表一起消失）。
  const candidateSlots = edgeSlots.slice(0, candidateEntries.length);
  const slotKey = (slot: HexSlot): string => `${slot.q},${slot.r}`;
  const reserved = new Set(candidateSlots.map(slotKey));
  const librarySlots = hexSlots(3 * maxRing * (maxRing + 1) + 1).filter(slot => !reserved.has(slotKey(slot)));
  const slotFor = new Map<string, HexSlot>();
  candidateEntries.forEach((entry, index) => {
    const slot = candidateSlots[index];
    if (slot) slotFor.set(entry.node.id, slot);
  });
  hexEntries.forEach((entry, index) => {
    const slot = librarySlots[index];
    if (slot) slotFor.set(entry.node.id, slot);
  });
  /** 还没落位的节点（候选超过右上边格位、或库内条目比空闲格位多）依次填进剩余格位。 */
  const usedSlots = new Set([...slotFor.values()].map(slotKey));
  const takeFreeSlot = (): HexSlot | undefined => {
    const free = librarySlots.find(slot => !usedSlots.has(slotKey(slot)));
    if (free) usedSlots.add(slotKey(free));
    return free;
  };
  for (const entry of ordered) {
    if (slotFor.has(entry.node.id)) continue;
    const slot = takeFreeSlot();
    if (!slot) break; // 格位用尽（到容量上限）才会剩下节点，绘制阶段会跳过对应边。
    slotFor.set(entry.node.id, slot);
  }
  // 用“最终落位”的格位计算包围盒：补进蜂窝的候选也要算进自适应缩放里，避免被画到画布外。
  const allSlots = [...slotFor.values()];
  const radiusOf = (entry: typeof positioned[number]): number => citationRadius(entry.node.citationCount);
  const maxRadius = Math.max(...ordered.map(radiusOf), 6);
  // 间距：先给一个紧凑默认值（约两个最大半径 + 6px），放不下再整体缩小。
  const fit = (spacing: number): { minX:number; maxX:number; minY:number; maxY:number } => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const slot of allSlots) {
      const { x, y } = hexToPixel(slot, spacing);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    return { minX, maxX, minY, maxY };
  };
  // 节点右侧/下方还有文字标签，边缘多留一点，避免点选到最外圈时标签被裁掉。
  const margin = maxRadius + 56;
  // 基础间距 = 两个最大半径 + 8px，再放大 1.5 倍（用户要求更松散的排布）。
  const SPACING_SCALE = 1.5;
  const available = width - margin * 2;
  const minSpacing = maxRadius * 2 * SPACING_SCALE;
  /** 一段间距能否把整个蜂窝塞进一屏（宽 + 高）。 */
  const fits = (value: number): boolean => {
    const probe = fit(value);
    const okWidth = probe.maxX - probe.minX + maxRadius * 2 <= available;
    // 高度要额外留出节点下方标签：只算 radius*2 会让底边标签被容器裁掉。
    const okHeight = boxHeight === null || probe.maxY - probe.minY + maxRadius * 2 + NETWORK_LABEL_SPACE <= boxHeight;
    return okWidth && okHeight;
  };
  // 二分找“能塞下的最大间距”，把空余空间真正用起来；旧实现从固定初值只缩不放，图会挤在左上角。
  let spacing = minSpacing;
  if (fits(minSpacing)) {
    let low = minSpacing;
    let high = Math.max(minSpacing * 2, Math.min(available, boxHeight ?? available));
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const mid = (low + high) / 2;
      if (fits(mid)) low = mid; else high = mid;
    }
    // 留 2% 余量，避免浮点误差让最外圈刚好压到画布边界。
    spacing = Math.max(minSpacing, low * 0.98);
  } else {
    // 基准间距都塞不下（节点多）时继续缩小，保证全部节点留在画布内。
    let low = 1;
    let high = minSpacing;
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const mid = (low + high) / 2;
      if (fits(mid)) low = mid; else high = mid;
    }
    spacing = Math.max(1, low * 0.98);
  }
  const box = fit(spacing);
  const spanY = box.maxY - box.minY;
  // 居中：按“含标签的视觉包围盒”居中，而不是只按节点圆心包围盒。
  // 下方多出 NETWORK_LABEL_SPACE 时，整体上移半个标签高度，保证底边标签仍在画布内。
  const offsetX = width / 2 - (box.minX + box.maxX) / 2;
  const visualTop = box.minY - maxRadius;
  const visualBottom = box.maxY + maxRadius + NETWORK_LABEL_SPACE;
  const offsetY = (boxHeight ?? Math.max(220, spanY + margin * 2)) / 2 - (visualTop + visualBottom) / 2;
  const nodes: PositionedNode[] = ordered.filter(entry => slotFor.has(entry.node.id)).map((entry) => {
    const slot = slotFor.get(entry.node.id)!;
    const { x, y } = hexToPixel(slot, spacing);
    return {
      ...entry.node,
      x: x + offsetX,
      y: y + offsetY,
      radius: radiusOf(entry),
      heat: entry.heat,
      relevance: entry.relevance,
      ring: slot.ring,
      q: slot.q,
      r: slot.r,
    };
  });
  const height = boxHeight ?? Math.max(220, spanY + margin * 2);
  const centerNode = nodes[0]!;
  return { nodes, width, height, center: { x: centerNode.x, y: centerNode.y } };
}
