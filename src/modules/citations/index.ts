/**
 * 模块 05：有方向的引文网络。
 *
 * 对外只暴露 CitationsService（src/contracts/services.ts）的实现与少量纯函数；
 * 网络访问一律通过注入的 HttpClient，凭据只通过 credentialRef 从安全存储解析。
 */
export { createCitationsService, type CitationStatisticsDetail, type CitationStatisticsSourceDetail, type CitationsServiceWithDetail } from './service.js';
export type { CitationServiceDependencies, SleepFn } from './deps.js';
export {
  CITATIONS_MODULE_ID,
  DEFAULT_CITATION_PROVIDER_IDS,
  defaultCitationSettings,
  readCitationSettings,
  type CitationProviderSelection,
  type CitationSettings,
} from './settings.js';
export type {
  CitationCountRequest,
  CitationCounts,
  CitationCredentialResolver,
  CitationProvider,
  CitationProviderEdgePage,
  CitationProviderPageRequest,
  ReferenceListParser,
  ReferenceParseInput,
} from './types.js';
export { createCrossrefProvider, CROSSREF_PROVIDER_ID } from './providers/crossref.js';
export { createOpenAlexProvider, OPENALEX_PROVIDER_ID } from './providers/openalex.js';
export { createSemanticScholarProvider, SEMANTIC_SCHOLAR_PROVIDER_ID } from './providers/semantic-scholar.js';
export { createDefaultCitationProviders } from './providers/defaults.js';
export { createDisabledReferenceParser, isReferenceParserEnabled } from './pdf-references.js';
export {
  dedupeEdges,
  edgeEndpointsKey,
  edgeRecordKey,
  enforceEdgeDirection,
  groupEdgesByEndpoints,
  isEdgeDirectionConsistent,
  normalizeDoi,
  normalizeOpenAlexId,
  orientEdge,
  workKey,
  type DirectionEnforcement,
} from './work-key.js';
export {
  resolveEdgeDisplay,
  resolvePageDisplay,
  type EdgeDisplaySelection,
} from './edge-display.js';
export {
  bibliographicCouplingCount,
  coCitationCount,
  toWorkKeys,
} from './statistics.js';
export { citationError, citationHttpError } from './errors.js';
