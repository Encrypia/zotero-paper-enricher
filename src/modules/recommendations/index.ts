/**
 * 模块 10：引文网络下一篇推荐。
 *
 * 对外暴露 `RecommendationsService` 的实现、可复现排序的纯函数，
 * 以及加入文库 / 状态标记等扩展方法。所有数据都经由注入的
 * Citations / Keywords / Metrics / Storage 服务取得；本模块不联网、不直接写 Zotero。
 */
export { createRecommendationsService, type RecommendationsServiceMethods } from './service.js';
export { createWorkMetadataFetcher, mergeMetadata, workNeedsMetadata, type WorkMetadata, type WorkMetadataFetcher } from './metadata.js';

export {
  buildCandidates,
  collectionLinkStrength,
  dedupeEdges,
  type CandidateBuildInput,
  type CandidateBuildResult,
  type NeighborExpansion,
  type SeedGraph,
} from './graph.js';

export {
  SCORE_NAME_LABELS,
  SCORE_NAME_ORDER,
  boundedCount,
  clamp01,
  orderRecommendations,
  recommendationLinkStrength,
  resolveRecommendationWeights,
  roundScore,
  scoreCandidate,
  scorePartValue,
  type ScoreInputs,
  type ScoreOutcome,
  type ScoreOptions,
} from './scoring.js';

export {
  describeDraftCoverage,
  parseDraftCitationKey,
  resolveDraftCitations,
  type DraftMatchOptions,
} from './draft.js';

export {
  describeReasonFact,
  describeReasons,
  describeRecommendation,
  recommendationBadges,
} from './explain.js';

export {
  DENIED_LOW_CONFIDENCE,
  DENIED_NO_CONFIRM,
  DENIED_NO_STRONG_ID,
  addRecommendationToLibrary,
  planLibraryAdd,
  type LibraryAddDeps,
} from './library.js';

export {
  identitiesMatch,
  isEdgeDirectionConsistent,
  mergeWorkIdentity,
  normalizeDoi,
  normalizeOpenAlexId,
  normalizeTitle,
  relatedItemKey,
  workKey,
  workKeyOrTitle,
} from './work-key.js';

export {
  DEFAULT_ALGORITHM_VERSION,
  DEFAULT_RECOMMENDATION_SETTINGS,
  MAX_CANDIDATE_CAP,
  REASON_ORDER,
  normalizeBudget,
  type AddToLibraryRequest,
  type CandidateGraphStats,
  type CandidateRecord,
  type CollectionItemSource,
  type CollectionListOptions,
  type DraftCitationEntry,
  type DraftResolution,
  type LibraryAddAction,
  type LibraryAddPlan,
  type LibraryAddResult,
  type RecommendationSettings,
  type RecommendationStatePort,
  type RecommendationWeights,
  type RecommendationsServiceDeps,
} from './types.js';
