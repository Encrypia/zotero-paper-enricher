import type { CitationDirection } from './citations.js';
import type { CollectionRef, ItemRef, WorkIdentity } from './identity.js';
import type { Provenance } from './provenance.js';
import type { ProviderResult } from './results.js';

/**
 * 推荐模式。
 *
 * - not_in_collection：默认含义是“不在当前收藏夹”，可包含子收藏夹；
 * - not_cited_in_draft：只有导入草稿引用清单并确认匹配覆盖后才可用，
 *   不得用“未收录”替代“未引用”。
 */
export type RecommendationMode = 'not_in_collection' | 'not_cited_in_draft';

export type RecommendationStatusFlag = 'in_other_collection' | 'read' | 'to_read' | 'ignored';

export type RecommendationReasonKind =
  | 'cited_by_collection_item'
  | 'shares_references'
  | 'co_cited'
  | 'topic_overlap'
  | 'method_overlap'
  | 'high_cumulative_citations'
  | 'high_recent_citations'
  | 'top_journal';

/**
 * 推荐理由中的事实。count 只能由图或索引计算得出，
 * AI 只负责解释已计算事实，不得自行编造“被几篇论文引用”。
 */
export interface RecommendationReasonFact {
  kind: RecommendationReasonKind;
  /** 缺失为 null，真实 0 写 0。 */
  count: number | null;
  /** 产生该事实的收藏夹内条目键。 */
  relatedItemKeys: string[];
  direction: CitationDirection | null;
  /** 年均引用标签使用的完整年份范围。 */
  years?: number[];
}

export interface RecommendationScorePart {
  components?: { name: string; share: number; rawValue: number | null; normalizedValue: number | null; source: string | null; years?: number[] }[];
  name: string;
  weight: number;
  rawValue: number | null;
  /** 归一化后的分值；归一数据不足时为 null 并在 missingData 中说明。 */
  normalizedValue: number | null;
}

export interface Recommendation {
  work: WorkIdentity;
  /** 1 起算的排序位次。 */
  rank: number;
  reasons: RecommendationReasonFact[];
  scoreParts: RecommendationScorePart[];
  totalScore: number | null;
  algorithmVersion: string;
  /** 缺失的归一数据，例如“无年份”“无学科指标”。 */
  missingData: string[];
  statusFlags: RecommendationStatusFlag[];
  coverageNotes: string[];
  /** v1.1.3：本条推荐的来源时间与来源；缺失时由结果级 provenance 兜底。 */
  provenance?: Provenance | null;
}

export interface RecommendationBudget {
  depth: number;
  maxCandidates: number;
}

export interface RecommendationRequest {
  mode: RecommendationMode;
  collection: CollectionRef | null;
  includeSubcollections: boolean;
  /**
   * v1.1.0：以选中文献为种子的推荐。
   * 从收藏夹入口进入时为空数组；从文献右键进入时为选中的条目。
   */
  seedItems: ItemRef[];
  /** 需要排除的已收录条目（通常就是选中的那些文献）。 */
  excludeItems: ItemRef[];
  /** not_cited_in_draft 模式必须提供的草稿引用标识。 */
  draftCitationKeys: string[] | null;
  budget: RecommendationBudget;
  /** v1.1.3：本次请求覆盖默认权重（四项之和须为 1）；缺省用 DEFAULT_RECOMMENDATION_WEIGHTS。 */
  weights?: Partial<Record<RecommendationScoreName, number>> | null;
  /**
   * 是否先用本地已存引文图初筛（v1.1.5 默认开）。
   *
   * 开启时不为候选池抓引文与邻居扩展，只对初筛出来的一批做被引/指标查询；
   * 关闭时回到「一跳全抓」的旧行为。
   */
  prefilter?: boolean | null;
}

export type RecommendationResult = ProviderResult<Recommendation[]>;

/** not_cited_in_draft 只有在导入了草稿引用清单后才允许使用。 */
export function canUseDraftMode(request: RecommendationRequest): boolean {
  return request.mode !== 'not_cited_in_draft' || (request.draftCitationKeys?.length ?? 0) > 0;
}

export const DEFAULT_RECOMMENDATION_BUDGET: RecommendationBudget = { depth: 1, maxCandidates: 30 };

export type RecommendationScoreName = 'collection_link' | 'cited_by' | 'impact_factor' | 'top_journal';

/**
 * 四项默认权重（v1.1.4 起取消关键词匹配分项）。
 * 缺失数据按 0 参与计算，同时写入 missingData 供界面标注，避免用户误以为论文质量差。
 */
export const DEFAULT_RECOMMENDATION_WEIGHTS: Readonly<Record<RecommendationScoreName, number>> = {
  collection_link: 0.4,
  cited_by: 0.25,
  impact_factor: 0.2,
  top_journal: 0.15,
};

/** 权重之和必须为 1（允许浮点误差）；否则排序不可比。 */
export function validateRecommendationWeights(weights: Partial<Record<RecommendationScoreName, number>>): string[] {
  const issues: string[] = [];
  let sum = 0;
  for (const [name, value] of Object.entries(weights)) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric < 0) issues.push(`权重 ${name} 必须是非负数`);
    else sum += numeric;
  }
  if (issues.length) return issues;
  if (Math.abs(sum - 1) > 1e-6) issues.push(`权重之和必须为 1，当前为 ${sum.toFixed(4)}`);
  return issues;
}

/** 展示顺序：首选一篇，其余作为备选。 */
export function sortRecommendations(items: readonly Recommendation[]): Recommendation[] {
  return [...items].sort((a, b) => {
    const scoreA = a.totalScore ?? Number.NEGATIVE_INFINITY;
    const scoreB = b.totalScore ?? Number.NEGATIVE_INFINITY;
    if (scoreA !== scoreB) return scoreB - scoreA;
    return a.rank - b.rank;
  });
}
