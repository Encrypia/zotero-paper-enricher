import type { CitationDirection, CitationEdge } from '../../contracts/citations.js';
import type { WorkIdentity } from '../../contracts/identity.js';
import type { RecommendationReasonFact } from '../../contracts/recommendations.js';
import {
  edgeKey,
  identitiesMatch,
  mergeWorkIdentity,
  relatedItemKey,
  workKeyOrTitle,
} from './work-key.js';
import type { CandidateGraphStats, CandidateRecord } from './types.js';

/** 一个种子的单向边集合：`references` 是种子引用了谁，`citations` 是谁引用了种子。 */
export interface SeedGraph {
  seed: WorkIdentity;
  references: CitationEdge[];
  citations: CitationEdge[];
}

/**
 * 邻居扩展结果（共同被引 / 共享参考文献）。
 *
 * 只扩展「种子的邻居」这一层：引用种子的作品再取它的参考文献（共同被引），
 * 被种子引用的作品再取它的引用者（文献耦合）。不再向更远处扩展。
 */
export interface NeighborExpansion {
  /** key = 引用种子的作品，value = 该作品的参考文献边。 */
  citingWorkReferences: Map<string, CitationEdge[]>;
  /** key = 被种子引用的作品，value = 引用该作品的边。 */
  referencedWorkCitations: Map<string, CitationEdge[]>;
}

export interface CandidateBuildInput {
  seeds: readonly WorkIdentity[];
  graphs: readonly SeedGraph[];
  expansions?: NeighborExpansion;
  budgetReached?: boolean;
  truncatedSources?: number;
  expansionTruncated?: boolean;
}

export interface CandidateBuildResult {
  candidates: CandidateRecord[];
  stats: CandidateGraphStats;
}

interface DirectLink {
  direction: CitationDirection;
  related: Set<string>;
}

interface Accumulator {
  work: WorkIdentity;
  key: string;
  direct: Map<CitationDirection, DirectLink>;
  /** 种子键 → 证据路径（引用它的作品键），用于共同被引计数。 */
  coCited: Map<string, Set<string>>;
  /** 种子键 → 共享参考文献键，用于文献耦合计数。 */
  sharedReferences: Map<string, Set<string>>;
}

function finalizeReasons(accumulator: Accumulator): RecommendationReasonFact[] {
  const reasons: RecommendationReasonFact[] = [];

  const referenceLink = accumulator.direct.get('references');
  if (referenceLink) {
    reasons.push({
      kind: 'cited_by_collection_item',
      count: referenceLink.related.size,
      relatedItemKeys: [...referenceLink.related].sort(),
      direction: 'references',
    });
  }
  const citationLink = accumulator.direct.get('citations');
  if (citationLink) {
    reasons.push({
      kind: 'cited_by_collection_item',
      count: citationLink.related.size,
      relatedItemKeys: [...citationLink.related].sort(),
      direction: 'citations',
    });
  }

  if (accumulator.coCited.size) {
    const paths = new Set<string>();
    for (const entry of accumulator.coCited.values()) {
      for (const value of entry) paths.add(value);
    }
    reasons.push({
      kind: 'co_cited',
      count: paths.size,
      relatedItemKeys: [...accumulator.coCited.keys()].sort(),
      direction: null,
    });
  }

  if (accumulator.sharedReferences.size) {
    const references = new Set<string>();
    for (const entry of accumulator.sharedReferences.values()) {
      for (const value of entry) references.add(value);
    }
    reasons.push({
      kind: 'shares_references',
      count: references.size,
      relatedItemKeys: [...accumulator.sharedReferences.keys()].sort(),
      direction: null,
    });
  }

  return reasons;
}

/**
 * 由引文图生成候选（纯函数，不调用任何服务）。
 *
 * 规则：
 * - 方向固定 `citingWork → citedWork`；方向不符的边计入 `inconsistentEdges` 并丢弃；
 * - `unresolved` 边（来源没给出可解析标识）只计数，不参与候选；
 * - 种子自身不会被当成候选；
 * - 相同作品（同一强标识符 / 条目键 / 题名+年份）只保留一条，理由合并。
 */
export function buildCandidates(input: CandidateBuildInput): CandidateBuildResult {
  const seeds = input.seeds;
  const seedRelatedKeys = new Map<string, string>();
  for (const seed of seeds) seedRelatedKeys.set(workKeyOrTitle(seed), relatedItemKey(seed));

  const accumulators = new Map<string, Accumulator>();
  let unresolvedEdges = 0;
  let inconsistentEdges = 0;

  const isSeed = (identity: WorkIdentity): boolean => seeds.some((seed) => identitiesMatch(seed, identity));

  const record = (identity: WorkIdentity): Accumulator => {
    const key = workKeyOrTitle(identity);
    const existing = accumulators.get(key);
    if (existing) {
      existing.work = mergeWorkIdentity(existing.work, identity);
      return existing;
    }
    const created: Accumulator = {
      work: identity,
      key,
      direct: new Map(),
      coCited: new Map(),
      sharedReferences: new Map(),
    };
    accumulators.set(key, created);
    return created;
  };

  const addDirect = (identity: WorkIdentity, direction: CitationDirection, related: string): void => {
    const accumulator = record(identity);
    const link = accumulator.direct.get(direction) ?? { direction, related: new Set<string>() };
    link.related.add(related);
    accumulator.direct.set(direction, link);
  };

  for (const graph of input.graphs) {
    const related = seedRelatedKeys.get(workKeyOrTitle(graph.seed)) ?? relatedItemKey(graph.seed);

    for (const edge of graph.references) {
      if (edge.unresolved) {
        unresolvedEdges += 1;
        continue;
      }
      if (!identitiesMatch(edge.citingWork, graph.seed)) {
        inconsistentEdges += 1;
        continue;
      }
      if (isSeed(edge.citedWork)) continue;
      addDirect(edge.citedWork, 'references', related);
    }

    for (const edge of graph.citations) {
      if (edge.unresolved) {
        unresolvedEdges += 1;
        continue;
      }
      if (!identitiesMatch(edge.citedWork, graph.seed)) {
        inconsistentEdges += 1;
        continue;
      }
      if (isSeed(edge.citingWork)) continue;
      addDirect(edge.citingWork, 'citations', related);
    }

    const expansion = input.expansions;
    if (!expansion) continue;

    // 共同被引：引用种子的作品还引用了谁。
    for (const edge of graph.citations) {
      if (edge.unresolved || !identitiesMatch(edge.citedWork, graph.seed)) continue;
      const citing = edge.citingWork;
      if (isSeed(citing)) continue;
      const citingKey = workKeyOrTitle(citing);
      const references = expansion.citingWorkReferences.get(citingKey);
      if (!references?.length) continue;
      for (const referenceEdge of references) {
        if (referenceEdge.unresolved) {
          unresolvedEdges += 1;
          continue;
        }
        if (!identitiesMatch(referenceEdge.citingWork, citing)) {
          inconsistentEdges += 1;
          continue;
        }
        const coCitedWork = referenceEdge.citedWork;
        if (isSeed(coCitedWork) || identitiesMatch(coCitedWork, citing)) continue;
        const accumulator = record(coCitedWork);
        const paths = accumulator.coCited.get(related) ?? new Set<string>();
        paths.add(citingKey);
        accumulator.coCited.set(related, paths);
      }
    }

    // 共享参考文献：引用了种子参考文献的其他作品。
    for (const edge of graph.references) {
      if (edge.unresolved || !identitiesMatch(edge.citingWork, graph.seed)) continue;
      const reference = edge.citedWork;
      if (isSeed(reference)) continue;
      const referenceKey = workKeyOrTitle(reference);
      const citations = expansion.referencedWorkCitations.get(referenceKey);
      if (!citations?.length) continue;
      for (const citationEdge of citations) {
        if (citationEdge.unresolved) {
          unresolvedEdges += 1;
          continue;
        }
        if (!identitiesMatch(citationEdge.citedWork, reference)) {
          inconsistentEdges += 1;
          continue;
        }
        const sharer = citationEdge.citingWork;
        if (isSeed(sharer)) continue;
        const accumulator = record(sharer);
        const shared = accumulator.sharedReferences.get(related) ?? new Set<string>();
        shared.add(referenceKey);
        accumulator.sharedReferences.set(related, shared);
      }
    }
  }

  const candidates: CandidateRecord[] = [...accumulators.values()]
    .map((accumulator) => {
      const relatedKeys = new Set<string>();
      for (const link of accumulator.direct.values()) {
        for (const key of link.related) relatedKeys.add(key);
      }
      for (const key of accumulator.coCited.keys()) relatedKeys.add(key);
      for (const key of accumulator.sharedReferences.keys()) relatedKeys.add(key);
      return {
        work: accumulator.work,
        key: accumulator.key,
        reasons: finalizeReasons(accumulator),
        seedKeys: [...relatedKeys].sort(),
      };
    })
    .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));

  return {
    candidates,
    stats: {
      unresolvedEdges,
      inconsistentEdges,
      budgetReached: input.budgetReached ?? false,
      truncatedSources: input.truncatedSources ?? 0,
      expansionTruncated: input.expansionTruncated ?? false,
      seedCount: seeds.length,
    },
  };
}

/** 收藏夹内连接强度：直接引用 1.0 / 共同被引 0.5 / 共享参考文献 0.3。 */
export function collectionLinkStrength(reasons: readonly RecommendationReasonFact[]): number {
  let total = 0;
  for (const reason of reasons) {
    const count = reason.count ?? 0;
    if (reason.kind === 'cited_by_collection_item') total += count;
    else if (reason.kind === 'co_cited') total += count * 0.5;
    else if (reason.kind === 'shares_references') total += count * 0.3;
  }
  return total;
}

/** 两个方向、多个来源均按已选条目去重；不能把路径数当作关联篇数。 */
export function directSeedCount(reasons: readonly RecommendationReasonFact[]): number {
  return new Set(reasons.filter(reason => reason.kind === 'cited_by_collection_item')
    .flatMap(reason => reason.relatedItemKeys)).size;
}

/** 去掉重复边，保持首次出现顺序。 */
export function dedupeEdges(edges: readonly CitationEdge[]): CitationEdge[] {
  const seen = new Set<string>();
  const result: CitationEdge[] = [];
  for (const edge of edges) {
    const key = edgeKey(edge);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(edge);
  }
  return result;
}
