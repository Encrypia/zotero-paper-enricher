import type { AbstractResult } from '../abstract.js';
import type { AffiliationResult, WorkAffiliation } from '../affiliation.js';
import type { AiConnectionTest, AiMaterialPreview, AiStructuredRequest, AiStructuredResponse, AiStructuredResult } from '../ai.js';
import type { CitationBudget, CitationResult, CitationDirection, CitationStatistics } from '../citations.js';
import type { FulltextResult, LocatedTextResult, TextExtractionRequest } from '../fulltext.js';
import type { CollectionRef, ItemRef, JournalIdentity, WorkIdentity } from '../identity.js';
import type { JobContext } from '../jobs.js';
import type { KeywordIndexResult, KeywordQuery, KeywordSearchResult } from '../keywords.js';
import type { PaperMaterial } from '../material.js';
import type { JournalMetricResult } from '../metrics.js';
import type { AiNoteResult } from '../notes.js';
import { notFound, notRequested, succeeded, type ProviderResult } from '../results.js';
import type { RecommendationRequest, RecommendationResult } from '../recommendations.js';
import type { ModuleSettings, SettingsStore } from '../settings.js';
import { SERVICE_NAMES, type ServiceMap, type ServiceName } from '../services.js';
import type {
  ItemAddOutcome,
  MigrationReport,
  StorageExport,
  StoredAbstract,
  StoredCitationGraph,
  StoredNoteSet,
  StorageService,
  TagRemovalPlan,
  WriteOutcome,
} from '../storage.js';
import { CONTRACTS_VERSION } from '../version.js';
import { fixtureIdentity, fixtureItemRef, fixtureProvenance } from './fixtures.js';

export interface MockCall {
  service: ServiceName;
  method: string;
  args: unknown[];
}

export interface MockRecorder {
  readonly calls: MockCall[];
  clear(): void;
  countOf(service: ServiceName, method?: string): number;
}

export interface MockServices {
  services: ServiceMap;
  recorder: MockRecorder;
}

function mockWriteOutcome(status: WriteOutcome['status'] = 'written'): WriteOutcome {
  return {
    status,
    writtenFields: status === 'written' ? ['abstractNote'] : [],
    reason: status === 'written' ? null : 'mock 未写入',
    conflictPreview: null,
    undoToken: status === 'written' ? 'mock-undo-token' : null,
  };
}

function mockMigration(): MigrationReport {
  return { fromVersion: CONTRACTS_VERSION, toVersion: CONTRACTS_VERSION, applied: [], skipped: [] };
}

function mockExport(): StorageExport {
  return { schemaVersion: CONTRACTS_VERSION, exportedAt: fixtureProvenance().fetchedAt, records: [] };
}

/** 内存设置存储：测试与离线开发用，不写 prefs。 */
export function createMockSettingsStore(initial: ModuleSettings[] = []): SettingsStore {
  const store = new Map<string, ModuleSettings>(initial.map((settings) => [settings.moduleId, settings]));
  return {
    readModule: async (moduleId: string) => store.get(moduleId) ?? null,
    writeModule: async (settings: ModuleSettings) => {
      store.set(settings.moduleId, settings);
    },
    listModules: async () => [...store.keys()],
    resetModule: async (moduleId: string) => {
      store.delete(moduleId);
    },
  };
}

/**
 * 各模块的默认 mock 实现。
 *
 * 特点：
 * - 不访问网络、不访问 Zotero、不读写文件；
 * - 返回结果满足 ProviderResult 不变量，未实现的能力明确返回 not_requested / not_found；
 * - 记录每次调用，便于断言“模块是否通过公共服务接口协作”。
 */
function defaultImplementations(): ServiceMap {
  const provenance = fixtureProvenance({ provider: 'mock' });
  const storedAbstract: StoredAbstract = { text: null, provenance: null, schemaVersion: CONTRACTS_VERSION };
  const storage: StorageService = {
    resolveIdentity: async (_ref: ItemRef, _ctx: JobContext) => succeeded(fixtureIdentity(), provenance),
    readAbstract: async (_ref: ItemRef, _ctx: JobContext) => succeeded(storedAbstract, provenance),
    writeAbstract: async (_request, _ctx: JobContext) => succeeded(mockWriteOutcome(), provenance),
    writeNote: async (_item: ItemRef, _note, _ctx: JobContext) => succeeded(mockWriteOutcome(), provenance),
    readNotes: async (_item: ItemRef, _ctx: JobContext): Promise<ProviderResult<StoredNoteSet>> =>
      succeeded({ item: _item, variants: [], schemaVersion: CONTRACTS_VERSION }, provenance),
    writeTags: async (_item: ItemRef, _tags: string[], _ctx: JobContext) =>
      succeeded(mockWriteOutcome(), provenance),
    readCitationGraph: async (
      identity: WorkIdentity,
      direction: CitationDirection,
      _ctx: JobContext,
    ): Promise<ProviderResult<StoredCitationGraph>> =>
      notFound<StoredCitationGraph>([], `mock 未保存 ${identity.doi ?? 'unknown'} 的 ${direction} 记录`),
    writeCitationGraph: async (_graph: StoredCitationGraph, _ctx: JobContext) =>
      succeeded(mockWriteOutcome(), provenance),
    writeMetrics: async (_metrics, _ctx: JobContext) => succeeded(mockWriteOutcome(), provenance),
    history: async (_ref: ItemRef, _ctx: JobContext) => succeeded([], provenance),
    undo: async (_token: string, _ctx: JobContext) => succeeded(mockWriteOutcome('skipped'), provenance),
    planTagRemoval: async (tag: string, _ctx: JobContext): Promise<ProviderResult<TagRemovalPlan>> =>
      succeeded(
        {
          tag,
          scope: 'library',
          itemCount: 0,
          collectionCount: 0,
          sample: [],
          includesUserTags: !tag.startsWith('pe/'),
          requiresTypedConfirmation: true,
          undoToken: 'mock-undo-token',
        },
        provenance,
      ),
    removeTag: async (_plan: TagRemovalPlan, typedConfirmation: string, _ctx: JobContext) =>
      succeeded(
        typedConfirmation === _plan.tag ? mockWriteOutcome() : mockWriteOutcome('skipped'),
        provenance,
      ),
    addItemFromIdentity: async (
      _identity: WorkIdentity,
      _target: CollectionRef | null,
      _ctx: JobContext,
    ): Promise<ProviderResult<ItemAddOutcome>> =>
      succeeded(
        { status: 'created', item: fixtureItemRef({ itemKey: 'MOCK0001' }), reason: null, undoToken: 'mock-undo-token' },
        provenance,
      ),
    addExistingItemToCollection: async (
      ref: ItemRef,
      _target: CollectionRef,
      _ctx: JobContext,
    ): Promise<ProviderResult<ItemAddOutcome>> =>
      succeeded({ status: 'linked_existing', item: ref, reason: null, undoToken: 'mock-undo-token' }, provenance),
    exportJson: async (_ctx: JobContext) => succeeded(mockExport(), provenance),
    importJson: async (_payload: StorageExport, _ctx: JobContext) => succeeded(mockMigration(), provenance),
    migrate: async (_ctx: JobContext) => succeeded(mockMigration(), provenance),
  };

  return {
    identity: {
      resolve: async (_ref: ItemRef, _ctx: JobContext) => succeeded(fixtureIdentity(), provenance),
      resolveJournal: async (_ref: ItemRef, _ctx: JobContext): Promise<ProviderResult<JournalIdentity>> =>
        succeeded(fixtureIdentity().journal, provenance),
    },
    storage,
    settings: createMockSettingsStore(),
    abstract: {
      findAbstract: async (_identity: WorkIdentity, _ctx: JobContext): Promise<AbstractResult> =>
        notFound([], 'mock 不提供摘要，请注入真实或自定义实现'),
    },
    affiliation: {
      findAffiliation: async (_identity: WorkIdentity, _ctx: JobContext): Promise<AffiliationResult> =>
        notFound([], 'mock 不提供机构数据'),
      saveManualAffiliation: async (
        _item: ItemRef,
        affiliation: WorkAffiliation,
        _ctx: JobContext,
      ): Promise<AffiliationResult> =>
        succeeded({ ...affiliation, manualEdited: true }, provenance),
    },
    fulltext: {
      findFulltext: async (_identity: WorkIdentity, _ctx: JobContext): Promise<FulltextResult> =>
        notFound([], 'mock 不提供全文'),
      extractText: async (_request: TextExtractionRequest, _ctx: JobContext): Promise<LocatedTextResult> =>
        notFound([], 'mock 不提供文本抽取'),
    },
    citations: {
      fetchEdges: async (
        identity: WorkIdentity,
        direction: CitationDirection,
        _budget: CitationBudget,
        _ctx: JobContext,
      ): Promise<CitationResult> =>
        succeeded(
          { identity, direction, edges: [], coverage: [], provenance, budgetReached: false },
          provenance,
        ),
      statistics: async (identity: WorkIdentity, _ctx: JobContext): Promise<ProviderResult<CitationStatistics>> =>
        succeeded(
          {
            work: identity,
            perSource: [],
            preferredSource: null,
            citingWorks: null,
            referencedWorks: null,
            coCitations: null,
            sharedReferences: null,
          },
          provenance,
        ),
      oneHopCandidates: async (
        _identity: WorkIdentity,
        _budget: CitationBudget,
        _ctx: JobContext,
      ): Promise<ProviderResult<WorkIdentity[]>> => succeeded([], provenance),
    },
    metrics: {
      lookupJournal: async (
        _journal: JournalIdentity,
        _years: number[],
        _ctx: JobContext,
      ): Promise<JournalMetricResult> => succeeded([], provenance),
    },
    ai: {
      testConnection: async (_config: unknown, _ctx: JobContext): Promise<AiConnectionTest> => ({
        ok: false,
        capabilities: { structuredOutput: false, streaming: false, maxContextTokens: null },
        model: 'mock',
        latencyMs: null,
        error: null,
      }),
      previewMaterials: async (request: AiStructuredRequest, _ctx: JobContext): Promise<AiMaterialPreview> => ({
        previewId: 'mock-preview',
        materials: request.materials,
        totalCharacters: request.materials.reduce((sum, item) => sum + item.text.length, 0),
        estimatedInputTokens: null,
        truncated: false,
        note: 'mock 预览，不发送任何请求',
      }),
      generateStructured: async <T>(
        _request: AiStructuredRequest,
        _ctx: JobContext,
      ): Promise<AiStructuredResult<T>> => notRequested<AiStructuredResponse<T>>([]),
    },
    notes: {
      buildNote: async (_material: PaperMaterial, _ctx: JobContext): Promise<AiNoteResult> =>
        notFound([], 'mock 不生成简记'),
    },
    keywords: {
      buildIndex: async (_material: PaperMaterial, _ctx: JobContext): Promise<KeywordIndexResult> =>
        notFound([], 'mock 不构建索引'),
      search: async (
        _query: KeywordQuery,
        _collection: CollectionRef | null,
        _ctx: JobContext,
      ): Promise<KeywordSearchResult> => succeeded([], provenance),
    },
    recommendations: {
      recommend: async (
        _request: RecommendationRequest,
        _ctx: JobContext,
      ): Promise<RecommendationResult> => succeeded([], provenance),
    },
  };
}

/**
 * 生成带调用记录的 mock 服务集合。
 * overrides 只替换指定服务，其余保持默认 mock。
 */
export function createMockServices(overrides: Partial<ServiceMap> = {}): MockServices {
  const calls: MockCall[] = [];
  const recorder: MockRecorder = {
    calls,
    clear() {
      calls.length = 0;
    },
    countOf(service, method) {
      return calls.filter((call) => call.service === service && (method === undefined || call.method === method))
        .length;
    },
  };

  const base = defaultImplementations();
  const services = {} as Record<ServiceName, Record<string, unknown>>;
  for (const name of SERVICE_NAMES) {
    const implementation = (overrides[name] ?? base[name]) as unknown as Record<string, unknown>;
    const wrapped: Record<string, unknown> = {};
    for (const [method, value] of Object.entries(implementation)) {
      if (typeof value !== 'function') continue;
      const fn = value as (...args: unknown[]) => unknown;
      wrapped[method] = (...args: unknown[]): unknown => {
        calls.push({ service: name, method, args });
        return fn(...args);
      };
    }
    services[name] = wrapped;
  }

  return { services: services as unknown as ServiceMap, recorder };
}
