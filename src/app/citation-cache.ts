import type { CitationsService } from '../contracts/services.js';
import type { StorageService } from '../contracts/storage.js';
import { cancelled, partial, succeeded } from '../contracts/results.js';

/** 推荐先复用已保存的引用关系（包含 DOI 与其他标识），缺缓存才请求来源。 */
export function withSavedCitationGraphs(remote: CitationsService, storage: StorageService): CitationsService {
  return {
    ...remote,
    async fetchEdges(identity, direction, budget, ctx) {
      if (ctx.signal.aborted) return cancelled();
      const saved = await storage.readCitationGraph(identity, direction, ctx);
      if (ctx.signal.aborted) return cancelled();
      if (!saved.value || !['success', 'partial'].includes(saved.status) || (!saved.value.edges.length && !saved.value.coverage.some(value => value.exhausted))) {
        return remote.fetchEdges(identity, direction, budget, ctx);
      }
      const graph = saved.value;
      const limit = Math.max(0, Math.trunc(budget.maxEdges));
      const limited = graph.edges.length > limit;
      const incomplete = !graph.coverage.length || graph.coverage.some(value => !value.exhausted);
      const provenance = graph.edges[0]?.provenance ?? saved.provenance!;
      const page = { identity, direction, edges: graph.edges.slice(0, limit), coverage: graph.coverage.map(value => limited ? { ...value, exhausted: false, truncatedReason: '推荐读取数量预算' } : value), provenance, budgetReached: limited || incomplete };
      return limited || incomplete
        ? partial(page, provenance, '使用本地已保存的引用关系；DOI/标识符列表尚未完整或达到读取预算，不代表总计数', saved.attempts)
        : succeeded(page, provenance, saved.attempts);
    },
  };
}
