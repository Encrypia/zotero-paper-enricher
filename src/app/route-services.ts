import type { AffiliationService, AbstractService, CitationsService } from '../contracts/services.js';
import type { CitationBudget, CitationDirection, CitationGraphPage, CitationStatistics } from '../contracts/citations.js';
import type { AffiliationResult } from '../contracts/affiliation.js';
import type { FulltextCandidate } from '../contracts/fulltext.js';
import type { FulltextService } from '../contracts/services.js';
import type { AbstractResult, KeywordResult } from '../contracts/abstract.js';
import type { JobContext } from '../contracts/jobs.js';
import type { WorkIdentity } from '../contracts/identity.js';
import { notFound, notRequested, type ProviderResult } from '../contracts/results.js';
import { routeFromIdentity, routeNote } from './item-route.js';

/**
 * 按路线切换服务实例。
 *
 * 摘要与机构抓取支持「同一套服务、两套来源设置」：中文条目用停掉海外内置来源的实例，
 * 国际条目保持用户原设置。这样不改模块内部，也不会动到用户保存的来源顺序。
 */
export function createRouteAwareAbstract(international: AbstractService, chinese: AbstractService): AbstractService {
  return {
    findAbstract(identity: WorkIdentity, ctx: JobContext): Promise<AbstractResult> {
      const target = routeFromIdentity(identity) === 'international' ? international : chinese;
      return target.findAbstract(identity, ctx);
    },
    findKeywords(identity: WorkIdentity, ctx: JobContext): Promise<KeywordResult> {
      const target = routeFromIdentity(identity) === 'international' ? international : chinese;
      return target.findKeywords ? target.findKeywords(identity, ctx) : Promise.resolve(notRequested([]));
    },
  };
}

export function createRouteAwareAffiliation(international: AffiliationService, chinese: AffiliationService): AffiliationService {
  return {
    findAffiliation(identity: WorkIdentity, ctx: JobContext): Promise<AffiliationResult> {
      const target = routeFromIdentity(identity) === 'international' ? international : chinese;
      return target.findAffiliation(identity, ctx);
    },
    saveManualAffiliation: (item, affiliation, ctx) => international.saveManualAffiliation(item, affiliation, ctx),
  };
}

/**
 * 中文条目的全文探测直接不发起：内置来源只有 arXiv 与 doi.org 两个入口，中文期刊与国内
 * 学位论文都没有能命中的目标。用户配了自定义全文来源时仍走原服务，让自定义模板拿到 DOI/题名。
 */
export function createRouteAwareFulltext<T extends FulltextService>(base: T, hasCustomSources: () => Promise<boolean>): T {
  return {
    ...base,
    async findFulltext(identity: WorkIdentity, ctx: JobContext) {
      if (routeFromIdentity(identity) !== 'international' && !(await hasCustomSources())) {
        return { ...notFound<FulltextCandidate>([], routeNote('chinese-journal', 'fulltext') ?? null) };
      }
      return base.findFulltext(identity, ctx);
    },
  };
}

/**
 * 中文条目的引文直接不请求：Crossref/OpenAlex/Semantic Scholar 不收录中文期刊与国内学位论文，
 * 逐个来源试一遍只会拖慢扫描，最后仍然得到空结果。
 *
 * 用泛型 + 展开保留 base 上的额外能力（例如带明细的抓取接口），避免包装后丢方法。
 */
export function createRouteAwareCitations<T extends CitationsService>(base: T): T {
  const skip = <R>(identity: WorkIdentity): ProviderResult<R> | null => {
    if (routeFromIdentity(identity) === 'international') return null;
    return { ...notRequested<R>([]), note: routeNote('chinese-journal', 'citations') };
  };
  return {
    ...base,
    async fetchEdges(identity: WorkIdentity, direction: CitationDirection, budget: CitationBudget, ctx: JobContext) {
      return skip<CitationGraphPage>(identity) ?? base.fetchEdges(identity, direction, budget, ctx);
    },
    async statistics(identity: WorkIdentity, ctx: JobContext) {
      return skip<CitationStatistics>(identity) ?? base.statistics(identity, ctx);
    },
    async oneHopCandidates(identity: WorkIdentity, budget: CitationBudget, ctx: JobContext) {
      return skip<WorkIdentity[]>(identity) ?? base.oneHopCandidates(identity, budget, ctx);
    },
  };
}
