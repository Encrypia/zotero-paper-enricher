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
  /** 来源明确提供的原文参考文献编号；不能以接口返回位置代替。 */
  referenceNumber?: number | null;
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
  /** 调用方只要持久化进度，不把整份已缓存关系图传回界面。 */
  persistOnly?: boolean;
  /** 首版只做一跳。 */
  depth: 1;
  maxEdges: number;
  /**
   * 本次每个来源最多翻几页。
   *
   * 不设时按服务自身的 `maxPagesPerProvider`（缺省不限页）。补全需要「每篇都往前走一步」，
   * 不能让一篇高被引文献把整轮跑完，所以由调用方传入较小的值；断点游标已落盘，下次接着抓。
   */
  maxPagesPerProvider?: number;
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

/**
 * 已保存的引文图是否还有「明确没抓完、下次能接着抓」的部分。
 *
 * 只有这些证据成立：
 * - 某来源的覆盖记录里还留着游标（`cursor !== null`）且没抓完；
 * - 来源是临时受限（限流 / 超时）：下次点补全确实还能多抓到内容；
 * - 老记录完全没有覆盖信息，只能靠数量判断（已抓到的关系少于来源报告的总数）。
 *
 * 来源报错里不可自愈的那一类（Key 无效、403、返回格式不对）和「某来源这次没参与」
 * 都不算待续抓：它们不会因为再点一次补全而变化。早期把这些算进来，会让每次补全都把
 * 已经补全的条目重新抓一遍。
 */
const TRANSIENT_COVERAGE = /限流|rate_limited|超时|timeout/i;

export function citationGraphPending(
  graph: {
    counts: readonly CitationSourceCount[];
    coverage: readonly CitationCoverage[];
    edges?: readonly unknown[];
  } | null | undefined,
): boolean {
  if (!graph) return true;
  const resumable = graph.coverage.some(
    value => !value.exhausted && (value.cursor !== null || TRANSIENT_COVERAGE.test(value.truncatedReason ?? '')),
  );
  if (resumable) return true;
  if (graph.coverage.length) return false;
  const counts = graph.counts.filter(
    value => value.count !== null && Number.isInteger(value.count) && value.count >= 0,
  );
  if (!counts.length) return false;
  const reported = Math.max(...counts.map(value => value.count as number));
  return (graph.edges?.length ?? 0) < reported;
}

/**
 * 参考文献排序是否仍需等待引文抓完。
 *
 * `pending` 继续表示“下次补全还能续抓”，界面上的 `+` 和续抓调度不变。
 * 排序使用的是已经落盘的 DOI 对照集，不应被一份本轮抓到 0 条、没有游标、
 * 仅因限流或超时停下的来源拖住；只要真正有进度或还有游标的来源都完成后，
 * 就可以先读 PDF 复核编号。来源下次仍会按 pending 继续补抓。
 */
export function citationOrderBlocked(
  pending: boolean,
  coverage: readonly CitationCoverage[],
): boolean {
  if (!pending) return false;
  if (!coverage.length) return true; // 老记录只能按 pending/数量判断
  const resumable = coverage.filter(
    value => !value.exhausted && (value.cursor !== null || TRANSIENT_COVERAGE.test(value.truncatedReason ?? '')),
  );
  // pending 与覆盖信息矛盾时保守等待，不跳过任何仍可能影响 DOI 集合的来源。
  if (!resumable.length) return true;
  return resumable.some(value => value.cursor !== null || value.fetched > 0);
}
