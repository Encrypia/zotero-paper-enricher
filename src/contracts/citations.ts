import type { WorkIdentity } from './identity.js';
import type { Provenance } from './provenance.js';
import type { ProviderResult } from './results.js';

/**
 * 边的方向固定为 citingWork → citedWork。
 * - references：当前文献引用了谁（当前文献是 citingWork）；
 * - citations：谁引用了当前文献（当前文献是 citedWork）。
 * 共同被引（co-citation）与文献耦合（bibliographic coupling）是统计量，不是边的方向。
 */
export type CitationDirection = 'references' | 'citations';

export interface CitationEdge {
  citingWork: WorkIdentity;
  citedWork: WorkIdentity;
  provenance: Provenance;
  /** 来源给出了引用关系但缺少可解析标识（无 DOI/ID），保留原始记录而非丢弃。 */
  unresolved: boolean;
  /** 未解析时保留来源给出的原始描述，例如题名或标识串。 */
  unresolvedLabel: string | null;
}

/** 单一来源的计数与抓取时间。不同来源的计数不得相加。 */
export interface CitationSourceCount {
  provider: string;
  /** 缺失为 null；来源明确返回 0 时写 0。 */
  count: number | null;
  fetchedAt: string;
}

export interface CitationCoverage {
  provider: string;
  /** 下次续抓游标；来源不支持或已耗尽为 null。 */
  cursor: string | null;
  fetched: number;
  /** 是否抓完来源提供的全部分页。抓完不等于现实文献完整。 */
  exhausted: boolean;
  truncatedReason: string | null;
}

export interface CitationGraphPage {
  /** 本方向的所有可用来源均在本次任务暂停，保留断点并稍后重试。 */
  sourcesPaused?: boolean;
  identity: WorkIdentity;
  direction: CitationDirection;
  edges: CitationEdge[];
  coverage: CitationCoverage[];
  provenance: Provenance;
  /** 本次是否触及深度或数量预算。 */
  budgetReached: boolean;
}

export type CitationResult = ProviderResult<CitationGraphPage>;

/** 单来源年度引用序列；覆盖范围内省略年份代表真实零值。 */
export interface AnnualCitations {
  provider: string;
  fetchedAt: string;
  fromYear: number;
  throughYear: number;
  counts: { year: number; count: number }[];
}

export interface CitationStatistics {
  work: WorkIdentity;
  perSource: CitationSourceCount[];
  /**
   * 顶层数字只取自该来源；为 null 时不得填充数字。
   * 需要展示多来源时保留 perSource 并分别标注来源。
   */
  preferredSource: string | null;
  citingWorks: number | null;
  referencedWorks: number | null;
  /** 与当前文献共同被引的文献数。 */
  coCitations: number | null;
  /** 与当前文献共享参考文献的文献数（文献耦合）。 */
  sharedReferences: number | null;
  /** 可与总计数来自不同来源，分别保留来源，不跨来源累加。 */
  annualCitations?: AnnualCitations | null;
}

export interface CitationBudget {
  /** 首版只做一跳。 */
  depth: 1;
  maxEdges: number;
}

/** 被引/参考文献计数一旦跨来源相加就会误导用户，此处直接拒绝。 */
export function forbidCrossSourceSum(): never {
  throw new Error('不同来源的被引计数不得相加；请保留 perSource 并分别标注来源');
}

export function createCitationCoverage(patch: Partial<CitationCoverage> & { provider: string }): CitationCoverage {
  return {
    provider: patch.provider,
    cursor: patch.cursor ?? null,
    fetched: patch.fetched ?? 0,
    exhausted: patch.exhausted ?? false,
    truncatedReason: patch.truncatedReason ?? null,
  };
}

/** 总次数和关系清单分别判断；明确零值可直接完成，缺少覆盖信息需续抓。 */
export function citationGraphPending(graph: { counts: readonly CitationSourceCount[]; coverage: readonly CitationCoverage[] } | null | undefined, expectedProviders?: readonly string[]): boolean {
  if (!graph) return true;
  const known = graph.counts.filter(value => value.count !== null);
  if (!graph.coverage.length && known.length && known.every(value => value.count === 0)) return false;
  const expected = expectedProviders ?? graph.coverage.map(value => value.provider);
  if (!expected.length) return !graph.coverage.length;
  return expected.some(provider => !graph.coverage.find(value => value.provider === provider)?.exhausted);
}
