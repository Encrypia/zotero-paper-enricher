import type {
  AgentCatalogPort,
  AgentCitationNetworkView,
  AgentCollectionAddRequest,
  AgentCollectionAddResult,
  AgentCollectionRemoveResult,
  AgentCollectionView,
  AgentCollectionWritePort,
  AgentCreator,
  AgentItemDetail,
  AgentRecommendationRequest,
  AgentRecommendationView,
} from '../../contracts/agent.js';
import type { CollectionRef, ItemRef, WorkIdentity } from '../../contracts/identity.js';
import { createJournalIdentity, createWorkIdentity, itemRefKey } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { JournalMetric } from '../../contracts/metrics.js';
import { createProvenance } from '../../contracts/provenance.js';
import { failed, notFound, partial, succeeded, type ProviderResult } from '../../contracts/results.js';
import type { ServiceMap } from '../../contracts/services.js';
import { createProviderError } from '../../contracts/errors.js';
import { normalizeNoteVariants } from '../../contracts/storage.js';
import type { RuntimeCollection, RuntimeItem, RuntimeZotero } from '../runtime.js';
import { readPdfBibliography } from '../adapters/pdf-bibliography.js';

/**
 * Agent 目录读取与收藏夹写入的真实实现（12 侧）。
 *
 * 数据来源只有两处，不建第二份真相：
 * - Zotero 本身：条目字段、作者、标签、收藏夹、所属关系；
 * - 插件存储：摘要、简记、作者关键词、机构、期刊指标、引文图。
 *
 * 写入一律走 `services.storage`（统一写入 + 撤销 + 历史），本文件不直接改 Zotero 条目。
 */

export interface AgentCatalogOptions {
  zotero: RuntimeZotero;
  services: ServiceMap;
  defaultLibraryId?: number;
}

const NON_BIBLIOGRAPHIC = new Set(['note', 'attachment', 'annotation', 'webpage', 'snapshot']);

function provenance(ctx: JobContext, method: string, note: string | null = null) {
  return createProvenance({
    provider: 'zotero',
    fetchedAt: ctx.now(),
    schemaVersion: '1.0.0',
    method,
    note,
  });
}

function readField(item: RuntimeItem, field: string): string {
  try {
    return item.getField(field) ?? '';
  } catch {
    return '';
  }
}

/** 年份从 Zotero 的 date 字段取前四位；不合法时为 null，不猜。 */
function readYear(item: RuntimeItem): number | null {
  const raw = readField(item, 'date');
  const match = /(1[5-9]\d{2}|20\d{2}|21\d{2})/.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  return Number.isInteger(year) ? year : null;
}

function readCreators(item: RuntimeItem): AgentCreator[] {
  const list = item.getCreators?.() ?? [];
  return list.map((creator) => ({
    creatorType: creator.creatorType ?? null,
    firstName: creator.firstName?.trim() || null,
    lastName: creator.lastName?.trim() || null,
    name: creator.name?.trim() || null,
  }));
}

function journalKeyOf(journal: { issn: string | null; issnL: string | null; title: string | null } | null, ref: ItemRef): string {
  return journal?.issn ?? journal?.issnL ?? journal?.title ?? itemRefKey(ref) ?? ref.itemKey;
}

function latestByYear(metrics: readonly JournalMetric[]): JournalMetric | null {
  return metrics.reduce<JournalMetric | null>(
    (best, current) => (best === null || (current.metricYear ?? -Infinity) > (best.metricYear ?? -Infinity) ? current : best),
    null,
  );
}

/** 指标摘要：IF 取 jif、分区优先中科院大类，Top 只要有一条显式标记就采信。 */
function summarizeMetrics(metrics: readonly JournalMetric[]): AgentItemDetail['extras']['metrics'] {
  if (!metrics.length) return null;
  const impact = latestByYear(metrics.filter((metric) => metric.system === 'jif' && metric.value !== null));
  const quartile =
    latestByYear(metrics.filter((metric) => metric.system === 'cas_major' && metric.quartile)) ??
    latestByYear(metrics.filter((metric) => metric.system === 'cas_minor' && metric.quartile)) ??
    latestByYear(metrics.filter((metric) => metric.system === 'jcr_quartile' && metric.quartile));
  const top = metrics.find((metric) => metric.topJournal !== null)?.topJournal ?? null;
  const updatedAt =
    metrics
      .map((metric) => metric.provenance?.fetchedAt ?? null)
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? null;
  return {
    impactFactor: impact?.value ?? null,
    quartile: quartile?.quartile ?? null,
    top,
    updatedAt,
  };
}

function neighborOf(identity: WorkIdentity): {
  doi: string | null;
  title: string | null;
  year: number | null;
  journalTitle: string | null;
} {
  return {
    doi: identity.doi,
    title: identity.title,
    year: identity.year,
    journalTitle: identity.journal.title,
  };
}

export function createAgentCatalogPort(options: AgentCatalogOptions): AgentCatalogPort {
  const { zotero, services } = options;
  const itemsApi = zotero.Items;
  if (!itemsApi) throw new Error('Zotero.Items 不可用');

  const resolveItem = async (ref: ItemRef): Promise<RuntimeItem | null> => {
    const found = await itemsApi.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
    return found ? ((found as unknown) as RuntimeItem) : null;
  };

  const itemById = async (id: number): Promise<RuntimeItem | null> => {
    const ready = await itemsApi.getAsync(id);
    const list = Array.isArray(ready) ? ready : [ready];
    return (list[0] as unknown as RuntimeItem) ?? null;
  };

  /** 「有全文」= 存在带本地文件的 PDF 附件；只有附件记录但文件缺失不算。 */
  const hasLocalPdf = async (item: RuntimeItem): Promise<boolean> => {
    let ids: number[] = [];
    try {
      ids = item.getAttachments();
    } catch {
      return false;
    }
    for (const id of ids) {
      const attachment = await itemById(id);
      if (!attachment || attachment.deleted) continue;
      if ((attachment.attachmentContentType ?? '').toLowerCase() !== 'application/pdf') continue;
      try {
        if (await attachment.fileExists()) return true;
      } catch {
        continue;
      }
    }
    return false;
  };

  const collectionRefs = (item: RuntimeItem): CollectionRef[] => {
    const result: CollectionRef[] = [];
    for (const id of item.getCollections()) {
      const collection = zotero.Collections?.get(id);
      if (collection) result.push({ libraryId: collection.libraryID, collectionKey: collection.key });
    }
    return result;
  };

  const extrasOf = async (
    ref: ItemRef,
    tags: readonly string[],
    ctx: JobContext,
  ): Promise<AgentItemDetail['extras']> => {
    const [abstract, notes, affiliation, identity] = await Promise.all([
      services.storage.readAbstract(ref, ctx).catch(() => null),
      services.storage.readNotes(ref, ctx).catch(() => null),
      services.storage.affiliations?.readAffiliation(ref, ctx).catch(() => null) ?? Promise.resolve(null),
      services.storage.resolveIdentity(ref, ctx).catch(() => null),
    ]);

    let metrics: AgentItemDetail['extras']['metrics'] = null;
    const journalKey = identity?.value
      ? journalKeyOf(identity.value.journal, ref)
      : null;
    if (journalKey && services.storage.metrics) {
      const stored = await services.storage.metrics.readMetrics(journalKey, ctx).catch(() => null);
      if (stored?.value?.length) metrics = summarizeMetrics(stored.value);
    }

    let citations: AgentItemDetail['extras']['citations'] = null;
    if (identity?.value) {
      const [citing, references] = await Promise.all([
        services.storage.readCitationGraph(identity.value, 'citations', ctx).catch(() => null),
        services.storage.readCitationGraph(identity.value, 'references', ctx).catch(() => null),
      ]);
      const countOf = (result: ProviderResult<{ counts?: Array<{ count: number | null }> } | null> | null): number | null => {
        if (!result || (result.status !== 'success' && result.status !== 'partial')) return null;
        const counts = result.value?.counts ?? [];
        return counts.find((entry) => entry.count !== null)?.count ?? null;
      };
      const citingCount = countOf(citing);
      const referencesCount = countOf(references);
      if (citingCount !== null || referencesCount !== null) {
        citations = { citing: citingCount, references: referencesCount };
      }
    }

    const variants = notes?.value ? normalizeNoteVariants(notes.value.variants) : [];
    const noteOneLine =
      variants
        .map((variant) => variant.note?.oneLine ?? null)
        .filter((value): value is string => Boolean(value))
        .at(-1) ?? null;
    // 关键词就是作者关键词：插件写入时用 `pe/kw:` 前缀（旧数据可能只有 `pe/`），读回不带前缀。
    const KEYWORD_PREFIX = 'pe/kw:';
    const keywordTerms = tags
      .filter((tag) => tag.toLowerCase().startsWith(KEYWORD_PREFIX))
      .map((tag) => tag.slice(KEYWORD_PREFIX.length).trim())
      .filter((term) => term.length > 0);
    const institutions = affiliation?.value?.institutions ?? [];

    return {
      abstractCharacters: abstract?.value?.text?.trim().length ?? 0,
      note: noteOneLine,
      hasNote: Boolean(noteOneLine) || variants.length > 0,
      keywords: keywordTerms,
      affiliationInstitutionCount: institutions.length,
      affiliationCountryCount: affiliation?.value?.countries?.length ?? 0,
      metrics,
      citations,
    };
  };

  return {
    async details(refs, ctx) {
      const rows: AgentItemDetail[] = [];
      let missing = 0;
      for (const ref of refs) {
        if (ctx.signal.aborted) break;
        const item = await resolveItem(ref);
        if (!item || item.deleted || NON_BIBLIOGRAPHIC.has(item.itemType)) {
          missing += 1;
          continue;
        }
        // 会议论文用 proceedingsTitle、书章用 bookTitle：只认 publicationTitle 会让这类条目
        // 在"期刊"栏永远为空，误以为没补全。
        const journalTitle =
          readField(item, 'publicationTitle').trim() ||
          readField(item, 'proceedingsTitle').trim() ||
          readField(item, 'bookTitle').trim() ||
          null;
        const issn = readField(item, 'ISSN').trim() || null;
        const abstractText = readField(item, 'abstractNote');
        const tags = item.getTags().map((tag) => tag.tag);
        rows.push({
          item: { libraryId: item.libraryID, itemKey: item.key },
          itemType: item.itemType,
          title: readField(item, 'title').trim() || null,
          doi: readField(item, 'DOI').trim() || null,
          year: readYear(item),
          journal: journalTitle || issn ? { title: journalTitle, issn } : null,
          authors: readCreators(item),
          fields: {
            publicationTitle: journalTitle,
            volume: readField(item, 'volume').trim() || null,
            issue: readField(item, 'issue').trim() || null,
            pages: readField(item, 'pages').trim() || null,
            language: readField(item, 'language').trim() || null,
            url: readField(item, 'url').trim() || null,
            extra: readField(item, 'extra').trim() || null,
          },
          tags,
          collections: collectionRefs(item),
          missing: {
            abstract: !abstractText.trim(),
            fulltext: !(await hasLocalPdf(item)),
          },
          extras: await extrasOf({ libraryId: item.libraryID, itemKey: item.key }, tags, ctx),
        });
      }
      if (ctx.signal.aborted) return partial(rows, provenance(ctx, 'item-details'), '请求已取消，已返回部分条目');
      if (!rows.length) return notFound([], '条目不存在、已删除或不是可读取的文献');
      const note = missing > 0 ? `${missing} 个条目不存在、已删除或不是文献，已跳过` : null;
      return note
        ? partial(rows, provenance(ctx, 'item-details', note), note)
        : succeeded(rows, provenance(ctx, 'item-details'));
    },

    async collections(libraryId, ctx) {
      const target = libraryId ?? options.defaultLibraryId ?? zotero.Libraries?.userLibraryID ?? 1;
      const api = zotero.Collections;
      if (!api?.getByLibrary) return notFound([], '当前 Zotero 无收藏夹接口');
      // recursive=true：子收藏夹也要列出来，否则"论文下面的 1.3.2 小节"这类结构根本看不到。
      const recursive = api.getByLibrary(target, true);
      const flat = api.getByLibrary(target, false);
      const list = recursive.length >= flat.length ? recursive : flat;
      const rows: AgentCollectionView[] = [];
      for (const collection of list as RuntimeCollection[]) {
        let itemCount: number | null = null;
        try {
          itemCount = (await collection.getChildItems(true, false)).length;
        } catch {
          itemCount = null;
        }
        // 真实 Zotero 的 Collection 有 parentID 与 parentKey；只用 parentKey 时也能取到层级。
        const parentId = typeof (collection as { parentID?: unknown }).parentID === 'number'
          ? ((collection as { parentID: number }).parentID)
          : null;
        const parent = parentId === null ? null : (api.get(parentId) as RuntimeCollection | false);
        const parentKey =
          parent ? parent.key : ((collection as { parentKey?: string | null }).parentKey ?? null);
        rows.push({
          libraryId: collection.libraryID,
          collectionKey: collection.key,
          name: collection.name,
          parentCollectionKey: typeof parentKey === 'string' && parentKey.trim() ? parentKey : null,
          itemCount,
        });
      }
      if (!rows.length) return notFound([], `文库 ${target} 里没有收藏夹`);
      return succeeded(rows, provenance(ctx, 'list-collections'));
    },

    async citationNetwork(item, direction, ctx) {
      const identity = await services.storage.resolveIdentity(item, ctx);
      if (!identity.value) return notFound([], '身份不足，无法定位引文图（缺少 DOI 等强标识）');
      if (ctx.signal.aborted) return partial(
        { item, direction, counts: [], neighbors: [], coverage: [], updatedAt: null },
        provenance(ctx, 'citation-network'),
        '请求已取消',
      );
      const stored = await services.storage.readCitationGraph(identity.value, direction, ctx);
      if (stored.status !== 'success' && stored.status !== 'partial') {
        return notFound([], `尚未缓存 ${direction} 方向的引文图，请先在插件里补全引文`);
      }
      const graph = stored.value;
      if (!graph) return notFound([], `尚未缓存 ${direction} 方向的引文图`);
      const neighbors = graph.edges.map((edge) => {
        // references：当前文献引用了谁（邻居是 citedWork）；citations：谁引用了当前文献（邻居是 citingWork）。
        const work = direction === 'references' ? edge.citedWork : edge.citingWork;
        return { ...neighborOf(work), unresolved: edge.unresolved };
      });
      const seen = new Set<string>();
      const deduped = neighbors.filter((row) => {
        const key = row.doi ?? `${row.title ?? ''}|${row.year ?? ''}`;
        if (!key.trim() || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const view: Omit<AgentCitationNetworkView, 'nextCursor'> = {
        item,
        direction,
        counts: (graph.counts ?? []).map((entry) => ({
          provider: entry.provider,
          count: entry.count,
          fetchedAt: entry.fetchedAt,
        })),
        neighbors: deduped,
        coverage: (graph.coverage ?? []).map((entry) => ({
          provider: entry.provider,
          fetched: entry.fetched,
          exhausted: entry.exhausted,
          truncatedReason: entry.truncatedReason,
        })),
        updatedAt: graph.edges[0]?.provenance?.fetchedAt ?? identity.provenance?.fetchedAt ?? null,
      };
      const incomplete = view.coverage.some((entry) => !entry.exhausted);
      return incomplete
        ? partial(view, provenance(ctx, 'citation-network', '来源未抓全'), '来源未抓全，列表长度不代表总计数')
        : succeeded(view, provenance(ctx, 'citation-network'));
    },

    async recommend(request: AgentRecommendationRequest, ctx) {
      const seeds = request.seedItems;
      if (seeds.length === 0 && !request.collection) {
        return notFound([], '需要收藏夹或种子文献');
      }
      const result = await services.recommendations.recommend(
        {
          mode: 'not_in_collection',
          collection: request.collection,
          includeSubcollections: request.includeSubcollections,
          seedItems: seeds,
          excludeItems: seeds,
          draftCitationKeys: null,
          budget: { depth: 1, maxCandidates: request.maxCandidates },
        },
        ctx,
      );
      if (!result.value) return result as unknown as ProviderResult<AgentRecommendationView[]>;
      const rows: AgentRecommendationView[] = result.value.map((entry) => ({
        work: {
          doi: entry.work.doi,
          title: entry.work.title,
          year: entry.work.year,
          journalTitle: entry.work.journal.title,
        },
        item: entry.work.item ?? null,
        rank: entry.rank,
        score: entry.totalScore,
        reasons: entry.reasons.map((reason) => `${reason.kind}${reason.count === null ? '' : `(${reason.count})`}`),
        statusFlags: [...entry.statusFlags],
        missingData: [...entry.missingData],
      }));
      return { ...result, value: rows };
    },
  };
}

export function createAgentCollectionWritePort(options: AgentCatalogOptions): AgentCollectionWritePort {
  const { services, zotero } = options;

  /**
   * 按 DOI 解析完整书目，供"新建条目"使用。
   *
   * 只给 title + DOI 建条目会得到一条"瘦条目"：期刊/年份/作者/卷期页全空，
   * 之后连期刊指标都查不了（resolveJournal 需要 ISSN 或刊名）。
   * 解析失败时退回最小身份，不阻断入库。
   */
  const enrichIdentity = async (
    doi: string,
    title: string | null,
    ctx: import('../../contracts/jobs.js').JobContext,
  ): Promise<WorkIdentity> => {
    const minimal = createWorkIdentity({ doi: doi || null, title });
    if (!doi) return minimal;
    try {
      const bib = await readPdfBibliography(zotero, title ?? '', doi, ctx);
      const journalTitle = bib.fields.publicationTitle?.trim() || null;
      const issn = bib.fields.ISSN?.trim() || null;
      const year = parseYear(bib.fields.date);
      const authors = bib.creators
        .map((creator) =>
          creator.name ?? [creator.firstName, creator.lastName].filter(Boolean).join(' ').trim(),
        )
        .filter((name): name is string => Boolean(name && name.trim()));
      const resolvedTitle = bib.fields.title?.trim() || title;
      if (!journalTitle && !issn && year === null && !authors.length && !resolvedTitle) return minimal;
      return createWorkIdentity({
        doi,
        title: resolvedTitle,
        year,
        journal: createJournalIdentity({ title: journalTitle, issn }),
        authors,
      });
    } catch {
      return minimal;
    }
  };

  /**
   * 交给 Zotero 自己把 DOI 转成条目（等价于 Add Item by Identifier）。
   * 成功返回条目引用；不可用或失败返回 null，由调用方回退。
   */
  const addByIdentifierViaZotero = async (
    doi: string,
    libraryId: number,
    collectionKeys: readonly string[],
  ): Promise<ItemRef | null> => {
    const api = zotero as unknown as {
      Translate?: { Search?: new () => unknown };
      Collections?: { getByLibraryAndKeyAsync?(lib: number, key: string): Promise<{ id?: number } | null> };
    };
    const SearchCtor = api.Translate?.Search;
    if (typeof SearchCtor !== 'function') return null;
    try {
      const search = new SearchCtor() as {
        setIdentifier?(value: Record<string, string>): void;
        setLibraryID?(id: number): void;
        getTranslators?(): Promise<unknown[]>;
        setTranslator?(translators: unknown[]): void;
        translate?(options: Record<string, unknown>): Promise<Array<{ libraryID?: number; key?: string }>>;
      };
      search.setIdentifier?.({ DOI: doi });
      search.setLibraryID?.(libraryId);
      const translators = (await search.getTranslators?.()) ?? [];
      if (!translators.length) return null;
      search.setTranslator?.(translators);
      const collectionIDs: number[] = [];
      for (const key of collectionKeys) {
        try {
          const collection = await api.Collections?.getByLibraryAndKeyAsync?.(libraryId, key);
          if (collection?.id) collectionIDs.push(collection.id);
        } catch {
          // 收藏夹解析失败只影响归档。
        }
      }
      const items = (await search.translate?.({
        libraryID: libraryId,
        collections: collectionIDs,
        saveOptions: { forceType: false },
      })) ?? [];
      const created = items.find((item) => typeof item?.key === 'string' && item.key);
      if (!created?.key) return null;
      return { libraryId: created.libraryID ?? libraryId, itemKey: String(created.key) };
    } catch {
      return null;
    }
  };

  return {
    async remove(request, ctx) {
      const target = request.target;
      const items = Array.isArray(request.items) ? request.items : [];
      if (!items.length) {
        return failed(createProviderError({ provider: 'agent', message: 'items 不能为空' }));
      }
      const storage = services.storage as {
        removeExistingItemsFromCollection?(
          refs: ItemRef[],
          collection: typeof target,
          jobContext: typeof ctx,
        ): Promise<ProviderResult<{ status: 'removed' | 'not_present' | 'denied' | 'failed'; items: ItemRef[]; reason: string | null; undoToken: string | null }>>;
      };
      if (typeof storage.removeExistingItemsFromCollection !== 'function') {
        return failed(createProviderError({ provider: 'agent', message: '当前存储层不支持移出收藏夹' }));
      }
      const result = await storage.removeExistingItemsFromCollection(items, target, ctx);
      if (!result.value) return result as ProviderResult<AgentCollectionRemoveResult>;
      return {
        ...result,
        value: {
          status: result.value.status,
          items: result.value.items,
          reason: result.value.reason,
          undoToken: result.value.undoToken,
        },
      };
    },
    async add(request: AgentCollectionAddRequest, ctx) {
      if (request.item) {
        const result = await services.storage.addExistingItemToCollection(request.item, request.target, ctx);
        return mapOutcome(result);
      }
      const doi = request.doi?.trim() ?? '';
      if (!doi && !request.title) {
        return failed(
          createProviderError({ provider: 'agent', message: 'item、doi、title 至少要提供一项' }),
        );
      }
      // 有 DOI 时优先让 Zotero 自己建条目（Add Item by Identifier），
      // 字段/作者/期刊/年份等结构由官方翻译器保证，避免插件手拼导致的残缺条目。
      if (doi) {
        const libraryId = request.target?.libraryId ?? 1;
        const created = await addByIdentifierViaZotero(
          doi,
          libraryId,
          request.target?.collectionKey ? [request.target.collectionKey] : [],
        );
        if (created) {
          return succeeded(
            { status: 'created', item: created, reason: null, undoToken: null },
            provenance(ctx, 'add-item-by-identifier'),
          );
        }
      }
      // 回退：Zotero 不支持或翻译器失败时，走插件自己的书目解析与建条目。
      const identity = await enrichIdentity(doi, request.title, ctx);
      const result = await services.storage.addItemFromIdentity(identity, request.target, ctx);
      return mapOutcome(result);
    },
  };
}

/** 从 Zotero 的 date 字段取四位年份；不合法返回 null，不猜。 */
function parseYear(value: string | null | undefined): number | null {
  const match = /\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/.exec(String(value ?? ''));
  if (!match) return null;
  const year = Number(match[1]);
  return Number.isInteger(year) ? year : null;
}

function mapOutcome(
  result: ProviderResult<{
    status: AgentCollectionAddResult['status'];
    item: ItemRef | null;
    reason: string | null;
    undoToken: string | null;
  }>,
): ProviderResult<AgentCollectionAddResult> {
  if (!result.value) return result as ProviderResult<AgentCollectionAddResult>;
  return {
    ...result,
    value: {
      status: result.value.status,
      item: result.value.item,
      reason: result.value.reason,
      undoToken: result.value.undoToken,
    },
  };
}
