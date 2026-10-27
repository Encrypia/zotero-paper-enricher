import type { CitationDirection, CitationEdge } from '../../contracts/citations.js';
import type { WorkIdentity } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { ProviderResult } from '../../contracts/results.js';

/**
 * 单个来源一页的请求。
 * provider 只负责取数据并把它按 citing→cited 定向，分页、限流、预算由 service 统一处理。
 */
export interface CitationProviderPageRequest {
  /** 已处理的来源位置，仅用于兼容来源的官方基础分页。 */
  resumeOffset?: number;
  identity: WorkIdentity;
  direction: CitationDirection;
  /** null 表示从第一页开始。 */
  cursor: string | null;
  /** 本页最多需要的边数。 */
  limit: number;
  signal: AbortSignal;
  /** 由 credentialRef 从安全存储解析出的密钥；无凭据为 null。 */
  credential: string | null;
  /** 抓取时间（ISO 8601），用于该来源的 provenance。 */
  fetchedAt: string;
}

export interface CitationProviderEdgePage {
  edges: CitationEdge[];
  /** 下一页游标；null 表示该来源没有更多分页。 */
  nextCursor: string | null;
  /** 是否抓完来源的分页；不代表现实文献完整。 */
  exhausted: boolean;
  truncatedReason: string | null;
  sourceUrl: string | null;
  /** 覆盖或数据质量说明，例如“N 条记录缺少 citingPaper 已跳过”。 */
  note: string | null;
  /** 来源报告的总条数；未知为 null。 */
  reportedCount: number | null;
}

export interface CitationCountRequest {
  identity: WorkIdentity;
  signal: AbortSignal;
  credential: string | null;
}

/** 单来源计数：缺失为 null，来源明确返回 0 时写 0。 */
export interface CitationCounts {
  citingWorksByYear?: { year: number; count: number }[] | null;
  citingWorks: number | null;
  referencedWorks: number | null;
  sourceUrl: string | null;
}

export interface CitationProvider {
  /** 与设置里的 ProviderSetting.id 一致。 */
  readonly id: string;
  readonly label: string;
  /** Crossref 只有参考文献，不支持被引方向。 */
  supports(direction: CitationDirection): boolean;
  fetchPage(request: CitationProviderPageRequest): Promise<CitationProviderEdgePage>;
  fetchCounts(request: CitationCountRequest): Promise<CitationCounts>;
}

/** 凭据解析：prefs 里只有 credentialRef，明文只在安全存储里。 */
export interface CitationCredentialResolver {
  resolve(credentialRef: string): Promise<string | null>;
}

export interface ReferenceParseInput {
  text: string;
  sourceLabel: string;
}

/**
 * PDF 参考文献解析的能力边界。
 * 首版只留接口、默认关闭；不实现版面解析，也不复制第三方插件代码。
 */
export interface ReferenceListParser {
  readonly id: string;
  readonly label: string;
  readonly enabledByDefault: boolean;
  parse(input: ReferenceParseInput, ctx: JobContext): Promise<ProviderResult<CitationEdge[]>>;
}
