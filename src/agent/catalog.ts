import type {
  AgentCatalogPort,
  AgentCitationDirection,
  AgentCitationNetworkView,
  AgentClientIdentity,
  AgentCollectionAddRequest,
  AgentCollectionAddResult,
  AgentCollectionRemoveRequest,
  AgentCollectionRemoveResult,
  AgentCollectionView,
  AgentCollectionWritePort,
  AgentItemDetail,
  AgentMetadataPort,
  AgentMetadataRepairEntry,
  AgentPage,
  AgentRecommendationRequest,
  AgentRecommendationView,
} from '../contracts/agent.js';
import { checkPermission, normalizePageSize } from '../contracts/agent.js';
import type { ItemRef } from '../contracts/identity.js';
import type { JobContext } from '../contracts/jobs.js';
import { createProviderError } from '../contracts/errors.js';
import { cancelled, failed, notFound, type ProviderResult } from '../contracts/results.js';
import { assertAgentAllowed, invalidRequest, notReady } from './errors.js';
import { cursorFilterHash, decodeCursor, encodeCursor } from './validation.js';

/**
 * 目录读取与收藏夹写入（v1.6.0）。
 *
 * 职责边界：
 * - 本文件只做权限、参数边界、分页、审计与结果信封；
 * - 条目字段、收藏夹、引文网络与推荐的实际读取由 12 注入的 `AgentCatalogPort` 完成；
 * - 写入只经 `AgentCollectionWritePort`（内部走 storage 的统一写入与撤销），本文件不碰文库。
 */

export interface AgentCatalogReaderOptions {
  catalog?: AgentCatalogPort;
  collectionWriter?: AgentCollectionWritePort;
  /** 书目字段回填端口（修复瘦条目）。 */
  metadataRepair?: AgentMetadataPort;
  /** 单次详情读取最多条目数。 */
  maxItems: number;
  /** 引文网络单页上限。 */
  maxNeighbors: number;
  audit(client: AgentClientIdentity, details: Record<string, unknown>): Promise<void>;
}

export interface AgentCatalogReader {
  getItemDetails(
    client: AgentClientIdentity,
    refs: ItemRef[],
    ctx: JobContext,
  ): Promise<ProviderResult<AgentPage<AgentItemDetail>>>;
  listCollections(
    client: AgentClientIdentity,
    libraryId: number | null,
    ctx: JobContext,
  ): Promise<ProviderResult<AgentPage<AgentCollectionView>>>;
  getCitationNetwork(
    client: AgentClientIdentity,
    item: ItemRef,
    direction: AgentCitationDirection,
    limit: number,
    cursor: string | null,
    ctx: JobContext,
  ): Promise<ProviderResult<AgentCitationNetworkView>>;
  recommendItems(
    client: AgentClientIdentity,
    request: AgentRecommendationRequest,
    ctx: JobContext,
  ): Promise<ProviderResult<AgentPage<AgentRecommendationView>>>;
  addToCollection(
    client: AgentClientIdentity,
    request: AgentCollectionAddRequest,
    ctx: JobContext,
  ): Promise<ProviderResult<AgentCollectionAddResult>>;
  /** 批量移出收藏夹（不删除条目）。 */
  removeFromCollection(
    client: AgentClientIdentity,
    request: AgentCollectionRemoveRequest,
    ctx: JobContext,
  ): Promise<ProviderResult<AgentCollectionRemoveResult>>;
  /** 回填书目字段：只填空值，可整批执行。 */
  refreshItemMetadata(
    client: AgentClientIdentity,
    items: ItemRef[],
    ctx: JobContext,
  ): Promise<ProviderResult<AgentMetadataRepairEntry[]>>;
}

export function createAgentCatalogReader(options: AgentCatalogReaderOptions): AgentCatalogReader {
  const requireCatalog = (): AgentCatalogPort => {
    if (!options.catalog) throw notReady('未接线目录读取通道，该能力暂不可用', { capability: 'catalog' });
    return options.catalog;
  };

  /** 端口返回数组；失败时必须把 value 清空，不能把数组冒充成分页结果。 */
  const emptyValue = <T>(result: ProviderResult<unknown>): ProviderResult<T> => ({
    status: result.status,
    value: null,
    provenance: result.provenance,
    error: result.error,
    attempts: result.attempts,
    note: result.note,
  });

  return {
    async getItemDetails(client, refs, ctx) {
      assertAgentAllowed(checkPermission(client, 'read'));
      if (!Array.isArray(refs) || refs.length === 0) throw invalidRequest('items 不能为空');
      if (refs.length > options.maxItems) throw invalidRequest(`items 最多 ${options.maxItems} 项`);
      if (ctx.signal.aborted) return cancelled();
      const catalog = requireCatalog();
      const result = await catalog.details(refs, ctx);
      if (ctx.signal.aborted || result.status === 'cancelled') return cancelled();
      await options.audit(client, { tool: 'get_item_details', requested: refs.length, status: result.status });
      if (!result.value) return emptyValue<AgentPage<AgentItemDetail>>(result);
      const requested = new Set(refs.map((ref) => `${ref.libraryId}/${ref.itemKey}`));
      const rows = result.value.filter((row) => requested.has(`${row.item.libraryId}/${row.item.itemKey}`));
      if (!rows.length) return notFound([], '条目不存在、已删除或不是可读取的文献');
      const excluded = refs.length - rows.length;
      const page: AgentPage<AgentItemDetail> = { items: rows, nextCursor: null };
      const note = [
        result.note,
        excluded > 0 ? `${excluded} 个条目不存在、已删除或不是文献，已跳过` : null,
      ].filter(Boolean).join('；');
      if (!note) return { ...result, value: page };
      return { ...result, status: result.status === 'success' ? 'partial' : result.status, value: page, note };
    },

    async listCollections(client, libraryId, ctx) {
      assertAgentAllowed(checkPermission(client, 'read'));
      if (libraryId !== null && (!Number.isInteger(libraryId) || libraryId <= 0)) {
        throw invalidRequest('libraryId 必须是正整数');
      }
      if (ctx.signal.aborted) return cancelled();
      const catalog = requireCatalog();
      const result = await catalog.collections(libraryId, ctx);
      if (ctx.signal.aborted || result.status === 'cancelled') return cancelled();
      await options.audit(client, { tool: 'list_collections', libraryId, status: result.status });
      if (!result.value) return emptyValue<AgentPage<AgentCollectionView>>(result);
      const rows = [...result.value].sort(
        (left, right) =>
          left.libraryId - right.libraryId ||
          (left.parentCollectionKey ?? '').localeCompare(right.parentCollectionKey ?? '') ||
          left.name.localeCompare(right.name),
      );
      return { ...result, value: { items: rows, nextCursor: null } };
    },

    async getCitationNetwork(client, item, direction, limit, cursor, ctx) {
      assertAgentAllowed(checkPermission(client, 'read'));
      if (direction !== 'references' && direction !== 'citations') {
        throw invalidRequest('direction 只支持 references 或 citations');
      }
      if (!Number.isInteger(limit) || limit <= 0) throw invalidRequest('limit 必须是正整数');
      const pageSize = Math.min(Math.trunc(limit), options.maxNeighbors);
      if (ctx.signal.aborted) return cancelled();
      const catalog = requireCatalog();
      const filterHash = cursorFilterHash({
        tool: 'get_citation_network',
        item: `${item.libraryId}/${item.itemKey}`,
        direction,
      });
      const offset = decodeCursor(cursor, filterHash).offset;
      const result = await catalog.citationNetwork(item, direction, ctx);
      if (ctx.signal.aborted || result.status === 'cancelled') return cancelled();
      await options.audit(client, { tool: 'get_citation_network', item, direction, status: result.status });
      if (!result.value) return emptyValue<AgentCitationNetworkView>(result);
      const graph = result.value;
      const slice = graph.neighbors.slice(offset, offset + pageSize);
      const end = offset + slice.length;
      const value: AgentCitationNetworkView = {
        ...graph,
        neighbors: slice,
        nextCursor: end < graph.neighbors.length ? encodeCursor(end, filterHash) : null,
      };
      // 列表与计数是两件事：列表被截断时必须说清"这不是总数"，避免外部 AI 误用列表长度。
      const truncatedList = end < graph.neighbors.length;
      const incomplete = graph.coverage.some((entry) => !entry.exhausted);
      const note = [
        result.note,
        truncatedList ? `本次返回 ${slice.length} 条，列表还有 ${graph.neighbors.length - end} 条未返回` : null,
        incomplete ? '来源未抓全，列表长度不代表总计数；请以 counts 为准' : null,
      ].filter(Boolean).join('；');
      if (!note) return { ...result, value };
      return { ...result, status: result.status === 'success' ? 'partial' : result.status, value, note };
    },

    async recommendItems(client, request, ctx) {
      assertAgentAllowed(checkPermission(client, 'read'));
      if (!request.collection && request.seedItems.length === 0) {
        throw invalidRequest('seeds 与 collection 至少要提供一项');
      }
      if (!Number.isInteger(request.maxCandidates) || request.maxCandidates <= 0) {
        throw invalidRequest('maxCandidates 必须是正整数');
      }
      if (ctx.signal.aborted) return cancelled();
      const catalog = requireCatalog();
      const result = await catalog.recommend(request, ctx);
      if (ctx.signal.aborted || result.status === 'cancelled') return cancelled();
      await options.audit(client, {
        tool: 'recommend_items',
        collection: request.collection,
        seeds: request.seedItems.length,
        status: result.status,
      });
      if (!result.value) return emptyValue<AgentPage<AgentRecommendationView>>(result);
      const rows = [...result.value]
        .sort((left, right) => left.rank - right.rank)
        .slice(0, Math.min(Math.trunc(request.maxCandidates), normalizePageSize(null)));
      return { ...result, value: { items: rows, nextCursor: null } };
    },

    async removeFromCollection(client, request, ctx) {
      assertAgentAllowed(checkPermission(client, 'write_collection'));
      if (!request?.target) throw invalidRequest('target 不能为空');
      const items = Array.isArray(request.items) ? request.items.filter(Boolean) : [];
      if (!items.length) throw invalidRequest('items 不能为空');
      if (request.target.libraryId <= 0 || !String(request.target.collectionKey ?? '').trim()) {
        throw invalidRequest('target 必须包含有效的 libraryId + collectionKey');
      }
      if (ctx.signal.aborted) return cancelled();
      if (!options.collectionWriter?.remove) {
        throw notReady('未配置收藏夹写入通道，暂不能移出收藏夹', { capability: 'remove_from_collection' });
      }
      const result = await options.collectionWriter.remove({ target: request.target, items }, ctx);
      if (ctx.signal.aborted || result.status === 'cancelled') return cancelled();
      await options.audit(client, {
        tool: 'remove_from_collection',
        target: request.target,
        items,
        status: result.status,
        outcome: result.value?.status ?? null,
      });
      if (!result.value) {
        return failed(
          createProviderError({
            provider: 'agent',
            message: result.error?.message ?? result.note ?? '移出收藏夹没有返回结果',
          }),
        );
      }
      return result;
    },

    async addToCollection(client, request, ctx) {
      assertAgentAllowed(checkPermission(client, 'write_collection'));
      if (!request.target) throw invalidRequest('target 不能为空');
      if (!request.item && !request.doi && !request.title) {
        throw invalidRequest('item、doi、title 至少要提供一项');
      }
      if (ctx.signal.aborted) return cancelled();
      if (!options.collectionWriter) {
        throw notReady('未接线收藏夹写入通道，该能力暂不可用', { capability: 'add_to_collection' });
      }
      if (request.target.libraryId <= 0 || !request.target.collectionKey.trim()) {
        throw invalidRequest('target 必须是有效的 libraryId + collectionKey');
      }
      const result = await options.collectionWriter.add(request, ctx);
      if (ctx.signal.aborted || result.status === 'cancelled') return cancelled();
      await options.audit(client, {
        tool: 'add_to_collection',
        target: request.target,
        item: request.item,
        doi: request.doi,
        status: result.status,
        outcome: result.value?.status ?? null,
      });
      if (!result.value) {
        // 端口没给出结果时必须显式失败，不能让人以为已经加进去了。
        return failed(
          createProviderError({
            provider: 'agent',
            message: result.error?.message ?? result.note ?? '收藏夹写入没有返回结果',
          }),
        );
      }
      return result;
    },

    /**
     * 回填书目字段（修复"瘦条目"）。
     *
     * 只写空值；已修复过的条目再跑一次是幂等的（全部落在 skipped）。
     */
    async refreshItemMetadata(client, items, ctx) {
      assertAgentAllowed(checkPermission(client, 'fill_missing'));
      if (!items.length) throw invalidRequest('items 不能为空');
      if (items.length > options.maxItems) {
        throw invalidRequest(`单次最多 ${options.maxItems} 条`, { limit: options.maxItems });
      }
      if (ctx.signal.aborted) return cancelled();
      if (!options.metadataRepair) {
        throw notReady('未接线元数据回填通道，该能力暂不可用', { capability: 'refresh_item_metadata' });
      }
      const result = await options.metadataRepair.repair(items, ctx);
      if (ctx.signal.aborted || result.status === 'cancelled') return cancelled();
      await options.audit(client, {
        tool: 'refresh_item_metadata',
        items: items.length,
        status: result.status,
        written: (result.value ?? []).filter((entry) => entry.writtenFields.length || entry.writtenCreators).length,
      });
      if (!result.value) {
        return failed(
          createProviderError({
            provider: 'agent',
            message: result.error?.message ?? result.note ?? '元数据回填没有返回结果',
          }),
        );
      }
      return result;
    },
  };
}
