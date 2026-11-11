import type { CollectionRef, ItemRef, WorkIdentity } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import {
  DEFAULT_RECOMMENDATION_BUDGET,
  type RecommendationBudget,
  type RecommendationReasonFact,
  type RecommendationReasonKind,
  type RecommendationScoreName,
  type RecommendationStatusFlag,
} from '../../contracts/recommendations.js';
import type { ProviderResult } from '../../contracts/results.js';
import type { CitationsService, KeywordsService, MetricsService } from '../../contracts/services.js';
import type { ItemAddOutcome, StorageService } from '../../contracts/storage.js';

/** 五项权重；键必须与契约 `DEFAULT_RECOMMENDATION_WEIGHTS` 完全一致。 */
export type RecommendationWeights = Readonly<Record<RecommendationScoreName, number>>;

export interface CollectionListOptions {
  includeSubcollections: boolean;
}

/**
 * 收藏夹读取端口。
 *
 * 契约 `StorageService` 没有「列出收藏夹内条目」的能力（见 HANDOFF「接口变更请求」），
 * 因此由 12 在接线时注入本端口；未注入时收藏夹模式无法工作，种子模式仍可用。
 */
export interface CollectionItemSource {
  listItems(
    collection: CollectionRef,
    options: CollectionListOptions,
    ctx: JobContext,
  ): Promise<ProviderResult<ItemRef[]>>;
  /** 条目所属的其他收藏夹；未提供时无法判断 `in_other_collection`。 */
  listContainingCollections?(item: ItemRef, ctx: JobContext): Promise<ProviderResult<CollectionRef[]>>;
  /** 按身份查重；加入文库前必须经过它（或 `work.item`）。 */
  findByWorkIdentity?(identity: WorkIdentity, ctx: JobContext): Promise<ProviderResult<ItemRef | null>>;
}

/**
 * 用户反馈状态端口：不感兴趣 / 已读 / 稍后读 / 重新推荐。
 *
 * 契约只有 `RecommendationStatusFlag`，没有读写这些标记的服务方法，因此由 12 注入。
 */
export interface RecommendationStatePort {
  read(work: WorkIdentity, ctx: JobContext): Promise<ProviderResult<RecommendationStatusFlag[]>>;
  write(
    work: WorkIdentity,
    flags: RecommendationStatusFlag[],
    ctx: JobContext,
  ): Promise<ProviderResult<RecommendationStatusFlag[]>>;
}

export interface RecommendationsServiceDeps {
  citations: CitationsService;
  keywords: KeywordsService;
  metrics: MetricsService;
  storage: StorageService;
  collections?: CollectionItemSource;
  state?: RecommendationStatePort;
  /** 五项权重；缺省复用契约默认值。缺项按默认值补齐后必须和为 1。 */
  weights?: Partial<Record<RecommendationScoreName, number>>;
  algorithmVersion?: string;
  ifScale?: number;
  minimumDraftCoverage?: number;
  maxNeighborExpansions?: number;
  maxCollectionItems?: number;
  maxSeedItems?: number;
  keywordProbeLimit?: number;
  /** 候选元数据回填（年份/题目/期刊）；缺省不回填。 */
  workMetadata?: import('./metadata.js').WorkMetadataFetcher | null;
}

export interface RecommendationSettings {
  weights: RecommendationWeights;
  /** IF 线性归一参考上限；缺失时按 0 计。 */
  ifScale: number;
  /** 草稿清单可匹配比例下限；低于它必须标为「疑似未引用」并降级。 */
  minimumDraftCoverage: number;
  /** 共同被引 / 共享参考文献的邻居扩展次数预算（每个种子、每个方向）。 */
  maxNeighborExpansions: number;
  maxCollectionItems: number;
  maxSeedItems: number;
  keywordProbeLimit: number;
}

export const DEFAULT_RECOMMENDATION_SETTINGS: Readonly<
  Omit<RecommendationSettings, 'weights'>
> = {
  ifScale: 20,
  minimumDraftCoverage: 0.8,
  maxNeighborExpansions: 8,
  maxCollectionItems: 500,
  maxSeedItems: 20,
  keywordProbeLimit: 5,
};

/** 单次推荐最多返回的候选数上限，避免异常请求拖垮界面。 */
export const MAX_CANDIDATE_CAP = 200;

export const DEFAULT_ALGORITHM_VERSION = 'recommendations/1.2.0-network';

export interface CandidateGraphStats {
  unresolvedEdges: number;
  inconsistentEdges: number;
  budgetReached: boolean;
  truncatedSources: number;
  expansionTruncated: boolean;
  seedCount: number;
}

/** 候选记录：一条推荐的全部事实来源。 */
export interface CandidateRecord {
  work: WorkIdentity;
  key: string;
  reasons: RecommendationReasonFact[];
  seedKeys: string[];
}

/** 草稿引用清单条目：标题 + 可选作者/年份。 */
export interface DraftCitationEntry {
  raw: string;
  title: string;
  author: string | null;
  year: number | null;
}

export interface DraftResolution {
  entries: DraftCitationEntry[];
  matched: DraftCitationEntry[];
  unmatched: DraftCitationEntry[];
  /** 已确认被草稿引用的工作键，用于排除候选。 */
  citedKeys: Set<string>;
  /** 可匹配条目 / 总条目。 */
  ratio: number;
  sufficient: boolean;
  threshold: number;
}

export interface AddToLibraryRequest {
  work: WorkIdentity;
  target: CollectionRef | null;
  /** 必须由用户显式触发；false 直接拒绝，不写任何数据。 */
  confirmed: boolean;
  /** 推荐结果里已知的库内条目（已在文库但不在目标收藏夹）。 */
  existingItem?: ItemRef | null;
}

export type LibraryAddAction = 'create_item' | 'link_existing' | 'already_present' | 'denied';

export interface LibraryAddPlan {
  action: LibraryAddAction;
  reason: string | null;
  existingItem: ItemRef | null;
  target: CollectionRef | null;
}

export type LibraryAddResult = ProviderResult<ItemAddOutcome>;

/** 推荐理由的排序顺序，保证输出稳定。 */
export const REASON_ORDER: readonly RecommendationReasonKind[] = [
  'cited_by_collection_item',
  'co_cited',
  'shares_references',
  'topic_overlap',
  'method_overlap',
  'high_cumulative_citations',
  'high_recent_citations',
  'top_journal',
];

/** 预算归一：首版只支持 depth=1，数量预算收敛到 [1, MAX_CANDIDATE_CAP]。 */
export function normalizeBudget(budget: RecommendationBudget | null | undefined): RecommendationBudget {
  const raw = budget ?? DEFAULT_RECOMMENDATION_BUDGET;
  const candidates = Number.isFinite(raw.maxCandidates)
    ? Math.trunc(raw.maxCandidates)
    : DEFAULT_RECOMMENDATION_BUDGET.maxCandidates;
  return {
    depth: 1,
    maxCandidates: Math.min(Math.max(candidates, 1), MAX_CANDIDATE_CAP),
  };
}
