import type {
  CitationBudget,
  CitationDirection,
  CitationEdge,
  CitationGraphPage,
  CitationResult,
  CitationStatistics,
} from '../../../src/contracts/citations.js';
import { createProviderError } from '../../../src/contracts/errors.js';
import {
  createJournalIdentity,
  createWorkIdentity,
  type CollectionRef,
  type ItemRef,
  type JournalIdentity,
  type WorkIdentity,
} from '../../../src/contracts/identity.js';
import type { JobContext } from '../../../src/contracts/jobs.js';
import type { KeywordHit, KeywordSearchResult } from '../../../src/contracts/keywords.js';
import type { JournalMetric } from '../../../src/contracts/metrics.js';
import { createMockJobContext, fixtureItemRef, fixtureProvenance, type MockJobContext } from '../../../src/contracts/mocks/index.js';
import { failed, notFound, succeeded, type ProviderResult } from '../../../src/contracts/results.js';
import type { CitationsService, KeywordsService, MetricsService } from '../../../src/contracts/services.js';
import type {
  AbstractWriteRequest,
  HistoryEntry,
  ItemAddOutcome,
  MigrationReport,
  StoredAbstract,
  StoredCitationGraph,
  StoredNoteSet,
  StorageExport,
  StorageService,
  TagRemovalPlan,
  WriteOutcome,
} from '../../../src/contracts/storage.js';
import type { AiNote } from '../../../src/contracts/notes.js';
import type { RecommendationStatusFlag, RecommendationScoreName } from '../../../src/contracts/recommendations.js';
import type { ProviderResult as Result } from '../../../src/contracts/results.js';
import {
  createRecommendationsService,
  identitiesMatch,
  workKeyOrTitle,
  type RecommendationsServiceMethods,
} from '../../../src/modules/recommendations/index.js';

export const PROV = fixtureProvenance({ provider: 'test' });
export const NOW = PROV.fetchedAt;

export function testContext(patch: Partial<JobContext> = {}): MockJobContext {
  return createMockJobContext({ now: () => NOW, ...patch });
}

export interface WorkOptions {
  doi?: string | null;
  openAlexId?: string | null;
  title?: string | null;
  year?: number | null;
  itemKey?: string | null;
  issn?: string | null;
  journalTitle?: string | null;
  authors?: string[];
  confidence?: number;
}

/** 构造作品身份；不传 doi/openAlexId/itemKey 时会得到一个只有题名的作品。 */
export function makeWork(options: WorkOptions = {}): WorkIdentity {
  const doi = options.doi ?? null;
  const matchedBy = doi ? ['doi' as const] : options.itemKey ? ['zotero_item' as const] : [];
  return createWorkIdentity({
    item: options.itemKey ? fixtureItemRef({ itemKey: options.itemKey }) : null,
    doi,
    openAlexId: options.openAlexId ?? null,
    journal: createJournalIdentity({
      issn: options.issn ?? null,
      title: options.journalTitle ?? null,
    }),
    title: options.title ?? null,
    authors: options.authors ?? [],
    year: options.year ?? null,
    matchedBy: [...matchedBy],
    matchConfidence: options.confidence ?? (doi ? 1 : options.itemKey ? 1 : 0.4),
  });
}

export function makeEdge(
  citing: WorkIdentity,
  cited: WorkIdentity,
  options: { unresolved?: boolean; label?: string | null } = {},
): CitationEdge {
  return {
    citingWork: citing,
    citedWork: cited,
    provenance: PROV,
    unresolved: options.unresolved ?? false,
    unresolvedLabel: options.label ?? null,
  };
}

export interface FakeCitationOptions {
  edges: CitationEdge[];
  /** key = workKeyOrTitle；value = 被引次数，null 表示来源未返回，'fail' 表示请求失败。 */
  statistics?: Record<string, number | null | 'fail'>;
  statisticsFail?: boolean;
  failFetch?: boolean;
  budgetReached?: boolean;
  truncated?: boolean;
}

export interface FakeCitations extends CitationsService {
  readonly fetchCalls: { key: string; direction: CitationDirection }[];
  readonly statisticCalls: string[];
}

export function createFakeCitations(options: FakeCitationOptions): FakeCitations {
  const fetchCalls: { key: string; direction: CitationDirection }[] = [];
  const statisticCalls: string[] = [];
  const citations: FakeCitations = {
    fetchCalls,
    statisticCalls,
    async fetchEdges(
      identity: WorkIdentity,
      direction: CitationDirection,
      _budget: CitationBudget,
      _ctx: JobContext,
    ): Promise<CitationResult> {
      fetchCalls.push({ key: workKeyOrTitle(identity), direction });
      if (options.failFetch) {
        return failed<CitationGraphPage>(
          createProviderError({ status: 504, message: '网络超时', provider: 'crossref' }),
        );
      }
      const edges = options.edges.filter((edge) =>
        direction === 'references'
          ? identitiesMatch(edge.citingWork, identity)
          : identitiesMatch(edge.citedWork, identity),
      );
      return succeeded(
        {
          identity,
          direction,
          edges,
          coverage: [
            {
              provider: 'test',
              cursor: null,
              fetched: edges.length,
              exhausted: !options.truncated,
              truncatedReason: options.truncated ? '分页截断' : null,
            },
          ],
          provenance: PROV,
          budgetReached: options.budgetReached ?? false,
        },
        PROV,
      );
    },
    async statistics(identity: WorkIdentity): Promise<ProviderResult<CitationStatistics>> {
      const key = workKeyOrTitle(identity);
      statisticCalls.push(key);
      if (options.statisticsFail) {
        return failed(createProviderError({ status: 504, message: '网络超时', provider: 'openalex' }));
      }
      const entry = options.statistics?.[key];
      if (entry === 'fail') {
        return failed(createProviderError({ status: 500, message: '被引接口失败', provider: 'openalex' }));
      }
      const count = entry === undefined ? null : entry;
      return succeeded(
        {
          work: identity,
          perSource: [],
          preferredSource: count === null ? null : 'openalex',
          citingWorks: count,
          referencedWorks: null,
          coCitations: null,
          sharedReferences: null,
        },
        PROV,
      );
    },
    async oneHopCandidates(): Promise<ProviderResult<WorkIdentity[]>> {
      return succeeded([], PROV);
    },
  };
  return citations;
}

export interface KeywordHitSpec {
  title: string;
  terms: string[];
  itemKey?: string | null;
  doi?: string | null;
}

export function createFakeKeywords(specs: KeywordHitSpec[] = [], options: { fail?: boolean } = {}): KeywordsService {
  return {
    async buildIndex() {
      return notFound([], '测试不建索引');
    },
    async search(query, _collection, _ctx): Promise<KeywordSearchResult> {
      if (options.fail) {
        return failed(createProviderError({ message: '关键词索引损坏', provider: 'keywords' }));
      }
      const text = query.text ?? '';
      const hits: KeywordHit[] = specs
        .filter((spec) => spec.title === text)
        .map((spec) => ({
          identity: makeWork({ doi: spec.doi ?? null, title: spec.title, itemKey: spec.itemKey ?? null }),
          matchedTerms: spec.terms,
          evidenceRefs: [],
          reason: '测试命中',
        }));
      return succeeded(hits, PROV);
    },
  };
}

export function metricOf(issn: string, patch: Partial<JournalMetric> = {}): JournalMetric {
  const journal: JournalIdentity = createJournalIdentity({ issn, title: `Journal ${issn}` });
  return {
    journal,
    system: 'jif',
    metricName: 'JIF',
    metricYear: 2023,
    publishedVersion: null,
    subject: null,
    value: 5,
    quartile: null,
    topJournal: null,
    provenance: PROV,
    matchEvidence: { matchedBy: 'issn', confidence: 1, matchedValue: issn },
    uncertain: false,
    ...patch,
  };
}

export function createFakeMetrics(
  table: Record<string, JournalMetric[] | 'fail'> = {},
): MetricsService & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async lookupJournal(journal) {
      const key = journal.issn ?? journal.issnL ?? journal.title ?? '';
      calls.push(key);
      const entry = table[key];
      if (entry === 'fail') {
        return failed(createProviderError({ status: 503, message: '指标服务不可用', provider: 'easyscholar' }));
      }
      if (!entry) return succeeded([], PROV);
      return succeeded(entry, PROV);
    },
  };
}

export interface FakeStorageBundle {
  storage: StorageService;
  added: { identity: WorkIdentity; target: CollectionRef | null }[];
  linked: { item: ItemRef; target: CollectionRef }[];
  resolved: string[];
}

function writeOutcome(status: WriteOutcome['status'] = 'written'): WriteOutcome {
  return {
    status,
    writtenFields: ['mock'],
    reason: null,
    conflictPreview: null,
    undoToken: status === 'written' ? 'undo-mock' : null,
  };
}

/** 内存 storage：只需 resolveIdentity / 两条入库路径，其余返回可解释的空结果。 */
export function createFakeStorage(
  resolve: (ref: ItemRef) => WorkIdentity | null,
  options: { addStatus?: ItemAddOutcome['status'] } = {},
): FakeStorageBundle {
  const added: { identity: WorkIdentity; target: CollectionRef | null }[] = [];
  const linked: { item: ItemRef; target: CollectionRef }[] = [];
  const resolved: string[] = [];
  const storage: StorageService = {
    async resolveIdentity(ref): Promise<Result<WorkIdentity>> {
      resolved.push(ref.itemKey);
      const identity = resolve(ref);
      return identity ? succeeded(identity, PROV) : notFound([], `未找到条目 ${ref.itemKey}`);
    },
    async readAbstract(): Promise<Result<StoredAbstract>> {
      return notFound([], '未实现');
    },
    async writeAbstract(_request: AbstractWriteRequest): Promise<Result<WriteOutcome>> {
      return notFound([], '未实现');
    },
    async writeNote(_item: ItemRef, _note: AiNote): Promise<Result<WriteOutcome>> {
      return notFound([], '未实现');
    },
    async readNotes(item: ItemRef): Promise<Result<StoredNoteSet>> {
      return succeeded({ item, variants: [], schemaVersion: '1.0.0' }, PROV);
    },
    async writeTags(): Promise<Result<WriteOutcome>> {
      return notFound([], '未实现');
    },
    async readCitationGraph(): Promise<Result<StoredCitationGraph>> {
      return notFound([], '未实现');
    },
    async writeCitationGraph(): Promise<Result<WriteOutcome>> {
      return notFound([], '未实现');
    },
    async writeMetrics(): Promise<Result<WriteOutcome>> {
      return notFound([], '未实现');
    },
    async history(): Promise<Result<HistoryEntry[]>> {
      return succeeded([], PROV);
    },
    async undo(): Promise<Result<WriteOutcome>> {
      return succeeded(writeOutcome('skipped'), PROV);
    },
    async planTagRemoval(): Promise<Result<TagRemovalPlan>> {
      return notFound([], '未实现');
    },
    async removeTag(): Promise<Result<WriteOutcome>> {
      return notFound([], '未实现');
    },
    async addItemFromIdentity(identity, target): Promise<Result<ItemAddOutcome>> {
      added.push({ identity, target });
      return succeeded(
        {
          status: options.addStatus ?? 'created',
          item: fixtureItemRef({ itemKey: 'NEWITEM1' }),
          reason: null,
          undoToken: 'undo-add',
        },
        PROV,
      );
    },
    async addExistingItemToCollection(item, target): Promise<Result<ItemAddOutcome>> {
      linked.push({ item, target });
      return succeeded({ status: 'linked_existing', item, reason: null, undoToken: 'undo-link' }, PROV);
    },
    async exportJson(): Promise<Result<StorageExport>> {
      return notFound([], '未实现');
    },
    async importJson(): Promise<Result<MigrationReport>> {
      return notFound([], '未实现');
    },
    async migrate(): Promise<Result<MigrationReport>> {
      return notFound([], '未实现');
    },
  };
  return { storage, added, linked, resolved };
}

export interface FakeCollectionsBundle {
  collections: {
    listItems(collection: CollectionRef, options: { includeSubcollections: boolean }, ctx: JobContext): Promise<Result<ItemRef[]>>;
    listContainingCollections(item: ItemRef, ctx: JobContext): Promise<Result<CollectionRef[]>>;
    findByWorkIdentity(identity: WorkIdentity, ctx: JobContext): Promise<Result<ItemRef | null>>;
  };
  listCalls: { collection: CollectionRef; includeSubcollections: boolean }[];
}

export function createFakeCollections(config: {
  items: ItemRef[];
  containing?: Record<string, CollectionRef[]>;
  libraryMatches?: Record<string, ItemRef>;
  fail?: boolean;
}): FakeCollectionsBundle {
  const listCalls: { collection: CollectionRef; includeSubcollections: boolean }[] = [];
  return {
    listCalls,
    collections: {
      async listItems(collection, options) {
        listCalls.push({ collection, includeSubcollections: options.includeSubcollections });
        if (config.fail) {
          return failed(createProviderError({ message: '收藏夹读取失败', provider: 'zotero' }));
        }
        return succeeded([...config.items], PROV);
      },
      async listContainingCollections(item) {
        return succeeded(config.containing?.[item.itemKey] ?? [], PROV);
      },
      async findByWorkIdentity(identity) {
        const key = workKeyOrTitle(identity);
        return succeeded(config.libraryMatches?.[key] ?? null, PROV);
      },
    },
  };
}

export interface FakeStateBundle {
  state: {
    read(work: WorkIdentity, ctx: JobContext): Promise<Result<RecommendationStatusFlag[]>>;
    write(work: WorkIdentity, flags: RecommendationStatusFlag[], ctx: JobContext): Promise<Result<RecommendationStatusFlag[]>>;
  };
  store: Map<string, RecommendationStatusFlag[]>;
  writes: { key: string; flags: RecommendationStatusFlag[] }[];
}

export function createFakeState(initial: Record<string, RecommendationStatusFlag[]> = {}): FakeStateBundle {
  const store = new Map<string, RecommendationStatusFlag[]>(Object.entries(initial));
  const writes: { key: string; flags: RecommendationStatusFlag[] }[] = [];
  return {
    store,
    writes,
    state: {
      async read(work) {
        return succeeded([...(store.get(workKeyOrTitle(work)) ?? [])], PROV);
      },
      async write(work, flags) {
        const key = workKeyOrTitle(work);
        writes.push({ key, flags: [...flags] });
        store.set(key, [...flags]);
        return succeeded([...flags], PROV);
      },
    },
  };
}

export function collectionRef(collectionKey = 'COLL0001'): CollectionRef {
  return { libraryId: 1, collectionKey };
}

export function itemRef(itemKey: string): ItemRef {
  return fixtureItemRef({ itemKey });
}

/** 从推荐结果里取出指定 DOI 的条目。 */
export function recommendationByDoi<T extends { work: WorkIdentity }>(
  items: readonly T[],
  doi: string,
): T | undefined {
  return items.find((item) => item.work.doi === doi);
}

export interface TestWorld {
  service: RecommendationsServiceMethods;
  citations: FakeCitations;
  keywords: KeywordsService;
  metrics: MetricsService & { calls: string[] };
  storage: FakeStorageBundle;
  collections: FakeCollectionsBundle | null;
  state: FakeStateBundle;
  ctx: MockJobContext;
}

export interface TestWorldConfig {
  /** itemKey → 身份，用于 storage.resolveIdentity。 */
  identities?: Record<string, WorkIdentity>;
  edges?: CitationEdge[];
  statistics?: Record<string, number | null | 'fail'>;
  statisticsFail?: boolean;
  failFetch?: boolean;
  budgetReached?: boolean;
  truncated?: boolean;
  metrics?: Record<string, JournalMetric[] | 'fail'>;
  keywordHits?: KeywordHitSpec[];
  keywordsFail?: boolean;
  collectionItems?: ItemRef[];
  collectionsFail?: boolean;
  /** 传 null 表示不注入收藏夹端口。 */
  withCollections?: boolean;
  containing?: Record<string, CollectionRef[]>;
  libraryMatches?: Record<string, ItemRef>;
  flags?: Record<string, RecommendationStatusFlag[]>;
  weights?: Partial<Record<RecommendationScoreName, number>>;
  maxNeighborExpansions?: number;
  minimumDraftCoverage?: number;
}

export function buildTestWorld(config: TestWorldConfig = {}): TestWorld {
  const identities = config.identities ?? {};
  const storage = createFakeStorage((ref) => identities[ref.itemKey] ?? null);
  const citations = createFakeCitations({
    edges: config.edges ?? [],
    statistics: config.statistics,
    statisticsFail: config.statisticsFail,
    failFetch: config.failFetch,
    budgetReached: config.budgetReached,
    truncated: config.truncated,
  });
  const keywords = createFakeKeywords(config.keywordHits ?? [], { fail: config.keywordsFail });
  const metrics = createFakeMetrics(config.metrics ?? {});
  const withCollections = config.withCollections ?? true;
  const collections = withCollections
    ? createFakeCollections({
        items: config.collectionItems ?? [],
        containing: config.containing,
        libraryMatches: config.libraryMatches,
        fail: config.collectionsFail,
      })
    : null;
  const state = createFakeState(config.flags ?? {});

  const service = createRecommendationsService({
    citations,
    keywords,
    metrics,
    storage: storage.storage,
    collections: collections?.collections,
    state: state.state,
    weights: config.weights,
    maxNeighborExpansions: config.maxNeighborExpansions,
    minimumDraftCoverage: config.minimumDraftCoverage,
  });

  return {
    service,
    citations,
    keywords,
    metrics,
    storage,
    collections,
    state,
    ctx: testContext(),
  };
}
