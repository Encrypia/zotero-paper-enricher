import {createManualReferenceOrder} from './adapters/manual-reference-order.js';
import {createManualAffiliationList} from './adapters/manual-affiliation-list.js';
import {createManualJournalList} from './adapters/manual-journal-list.js';
import {createPdfMismatchHandler,createPdfIdentityWorkflow} from './adapters/pdf-identity.js';
import {createPdfIdentityPrompt} from './adapters/pdf-identity-dialog.js';
import {createPdfConfirmationQueue} from './pdf-confirmation-queue.js';
import { createMigrationLedger, createPrefLedgerStore, createStorageLedgerStore, type MigrationLedger } from './migration-ledger.js';
import {createPdfIssueStore} from './adapters/pdf-issues.js';
import {createPdfVerificationRecorder,createPdfVerificationLookup,readPdfVerified,readPreferredPdf} from './adapters/pdf-verification.js';
import {createPdfReferenceLayoutSource} from './adapters/pdf-reference-layout.js';
import {createReferenceDoiMatcher} from './adapters/reference-matcher.js';
import { withPdfReferenceOrder } from './adapters/reference-order.js';
import { createHeaderSelectionStore } from './adapters/header-selection.js';
import { SERVICE_NAMES, type ServiceMap } from '../contracts/index.js';
import { withSavedCitationGraphs } from './citation-cache.js';
import { createLiveMetrics } from './live-metrics.js';
import { createPublicMetricsProvider, createScriptPublicMetricsLoader } from './public-metrics.js';
import { createProvenance } from '../contracts/provenance.js';
import type { HttpClient } from '../contracts/http.js';
import type { JobContext } from '../contracts/jobs.js';
import type { JobLogger, LogLevel } from '../contracts/logging.js';
import type { RecommendationScoreName } from '../contracts/recommendations.js';
import { notFound, succeeded } from '../contracts/results.js';
import type { SettingsStore } from '../contracts/settings.js';
import { enabledProviders } from '../contracts/settings.js';
import { DEFAULT_CITATION_PROVIDER_IDS } from '../modules/citations/settings.js';
import type { StorageService } from '../contracts/storage.js';
import {
  createEventBus,
  createJobQueue,
  createModuleRegistry,
  createRateLimiter,
  createServiceContainer,
  type EventBus,
  type JobQueue,
  type LifecycleState,
  type ModuleDefinition,
  type MutableServiceContainer,
} from '../core/index.js';
import type { AppEvents } from '../core/events.js';
import { createAbstractService, createAffiliationService, defaultAbstractProviders, defaultAffiliationProviders, type PdfTextSource } from '../modules/abstract/index.js';
import { createChinaRouteSettings, isSupportedItemType } from './item-route.js';
import { createRouteAwareAbstract, createRouteAwareAffiliation, createRouteAwareCitations, createRouteAwareFulltext } from './route-services.js';
import { createAiService } from '../modules/ai/index.js';
import { createCitationsService } from '../modules/citations/index.js';
import { createFulltextService } from '../modules/fulltext/index.js';
import {
  createTopResolver,
  type TopResolver,
} from '../modules/metrics/index.js';
import { createNotesService } from '../modules/notes/index.js';
import {
  createRecommendationsService,
  createWorkMetadataFetcher,
  type CollectionItemSource,
  type RecommendationStatePort,
} from '../modules/recommendations/index.js';
import { createMemoryStorageBackend, createStorageServices, type StorageBackend } from '../modules/storage/index.js';
import { MENU_CONTRIBUTIONS, TOOLS_MENU_CONTRIBUTIONS, type MenuContribution } from '../ui/contributions.js';
import type { UiPreferences } from '../ui/settings-state.js';
import { createCredentialStore, createAiCredentialProvider } from './adapters/credentials.js';
import { createZoteroFileBackend, type FileBackendOptions } from './adapters/file-backend.js';
import { createZoteroFileFetcher } from './adapters/file-fetcher.js';
import { createZoteroFulltextGateway, createPdfTextSource } from './adapters/fulltext-gateway.js';
import { createNotesExtraFieldStore } from './adapters/extra-fields.js';
import { createZoteroHttpClient } from './adapters/http-client.js';
import {
  createBackendMetricsStore,
  createPrefsRecommendationStateStore,
  withStorageStores,
} from './adapters/optional-stores.js';
import { createMemoryPrefAccess, createZoteroPrefAccess, readJsonPref, writeJsonPref, type PrefAccess } from './adapters/prefs.js';
import { createDoiResolutionChecker } from './adapters/doi-resolution.js';
import { createDoiNegativeCache } from './doi-negative-cache.js';
import { createPrefsCustomSourceRegistry, createPrefsSettingsStore } from './adapters/settings-store.js';
import { UI_PREFERENCES_KEY, createPrefsUiPreferenceStore } from './adapters/ui-prefs.js';
import { createCollectionQuery, createZoteroLibraryGateway } from './adapters/zotero-library.js';
import type { AgentDiscoveryWriter } from '../agent/index.js';
import type { AgentSocketFactory } from './adapters/agent-socket.js';
import {
  createAgentIntegration,
  writeAgentSettings,
  type AgentIntegration,
  type AgentSettings,
} from './agent/integration.js';
import type { PromptService } from './adapters/prompt-service.js';
import { createJobContextFactory } from './job-context.js';
import { createAppLogger } from './logger.js';
import { createAiModelLister } from './ai-models.js';
import {runRequestedGoDiagnostic} from './adapters/go-network-diagnostic.js';
import { createAiCredentialManager } from './ai-credential.js';
import { createSourceCredentialManager,withSourceCredentials } from './source-credentials.js';
import { createJournalCatalog } from './journal-catalog.js';
import { builtinTopLists } from './top-lists.js';
import { reapplyTopFlags as reapplyTopFlagsToStorage } from './top-reapply.js';
import { createJournalMaintenance } from './journal-maintenance.js';
import { pruneExpiredHistory } from './store-retention.js';
import { createItemTreeColumns, type ItemTreeColumnHandle } from './item-tree-columns.js';
import { assertRuntimeCapabilities, type RuntimeItem, type RuntimeMainWindow, type RuntimeScope, type RuntimeZotero } from './runtime.js';
import { createUiBridge } from './ui.js';
import {applyInstitutionProxy,createInstitutionAccess} from './adapters/institution-access.js';
import {runFulltextMenuFlow} from './adapters/native-fulltext-menu.js';
import {createConnectorHandoff} from './adapters/connector-handoff.js';
import {createCstVault} from './adapters/cst-vault.js';
import { ensureStagingSearchDetailed, clearMergedStagingTags, createStagingMergeWatcher } from './adapters/staging-search.js';
import { clearAllStagingTags } from './adapters/staging-cleanup.js';
import {createCstBatch} from './adapters/cst-batch.js';
import {createCstNativeGateway,cstNativeCipher} from './adapters/cst-native.js';
import {openHandoffWindow,waitForHandoff} from './adapters/handoff-window.js';
import { CONTRACTS_VERSION } from '../contracts/version.js';
import { createCloudSync, type CloudSync } from './cloud-sync.js';
import { createNoteSync } from './note-sync.js';
import { joinLocalPath } from './adapters/local-path.js';
import { createCloudSyncData } from './cloud-sync-data.js';
import { createCloudWebDav, readZoteroWebDav } from './adapters/cloud-webdav.js';
import { createCloudRecordData, createSyncLibraryMapping, combineSyncData } from './cloud-sync-records.js';
import { createCloudSyncState } from './cloud-sync-state.js';

export interface CompositionOptions extends RuntimeScope {
  zotero: RuntimeZotero;
  /** 覆盖任意服务；测试注入 mock 或替换单个实现。 */
  overrides?: Partial<ServiceMap>;
  /** 使用内存 prefs 与内存存储后端（测试、离线排障）。 */
  inMemory?: boolean;
  /** 覆盖 HTTP 客户端（测试注入拒绝网络的实现）。 */
  http?: HttpClient;
  /** 跳过的模块 id（模块开关）。 */
  disabledModules?: readonly string[];
  logLevel?: LogLevel;
  now?: () => string;
  fileBackend?: FileBackendOptions;
  /*  * 插件版本；缺省 `0.3.11`（与 manifest 一致）。 */
  pluginVersion?: string;
  /** 插件 ID，注册条目列时由 Zotero 记录归属。 */
  pluginID?: string;
  /** Agent 接入的测试注入点。 */
  agent?: {
    socketFactory?: AgentSocketFactory | null;
    discoveryWriter?: AgentDiscoveryWriter;
    discoveryDirectory?: string;
    instanceId?: string;
    settings?: Partial<AgentSettings>;
    promptService?: PromptService;
  };
}

export interface PaperEnricherApp {
  readonly cloudSync: CloudSync | null;
  readonly journalCatalog: ReturnType<typeof createJournalCatalog>;
  readonly container: MutableServiceContainer;
  readonly registry: ReturnType<typeof createModuleRegistry>;
  /** 一次性迁移台账（诊断用）：哪些启动迁移已完成、哪些试过但失败。 */
  readonly migrations: MigrationLedger;
  readonly events: EventBus<AppEvents>;
  readonly queue: JobQueue;
  readonly logger: JobLogger;
  readonly services: ServiceMap;
  readonly ui: ReturnType<typeof createUiBridge>;
  /** 条目列表自定义列（Top/国家/机构/分区/IF/简记/标签）。 */
  readonly itemColumns: ItemTreeColumnHandle;
  /** 13 的接入面；被 `disabledModules` 关闭时为 null。 */
  readonly agent: AgentIntegration | null;
  /** 本地 PDF 文本源（不发网络请求），供窗口脚本与测试复用。 */
  readonly pdfText: PdfTextSource;
  createJobContext(jobId: string, signal: AbortSignal): JobContext;
  start(): Promise<void>;
  stop(): Promise<void>;
  state(): LifecycleState;
  onMainWindowLoad(window: RuntimeMainWindow): void;
  onMainWindowUnload(window: RuntimeMainWindow): void;
  menuContributions(): {
    item: readonly MenuContribution[];
    collection: readonly MenuContribution[];
    tools: readonly MenuContribution[];
  };
}

/** 模块定义：服务在容器里已注册，这里只表达顺序与生命周期。 */
function moduleDefinitions(
  container: MutableServiceContainer,
  logger: JobLogger,
  events: EventBus<AppEvents>,
  ui: { registerAllWindows(): void; unregisterAllWindows(): void },
  agent: { start(): Promise<unknown>; stop(): Promise<void>; refreshMenus(): void } | null,
): ModuleDefinition[] {
  const transition = (id: string): Pick<ModuleDefinition, 'start' | 'stop'> => ({
    start() {
      events.emit('module:started', { moduleId: id });
      logger.debug(`模块已启动: ${id}`);
    },
    stop() {
      events.emit('module:stopped', { moduleId: id });
      logger.debug(`模块已停止: ${id}`);
    },
  });

  const modules: ModuleDefinition[] = [
    { id: 'storage', requires: [], provides: ['identity', 'storage'], ...transition('storage') },
    { id: 'settings', requires: [], provides: ['settings'], ...transition('settings') },
    { id: 'abstract', requires: ['settings'], provides: ['abstract', 'affiliation'], ...transition('abstract') },
    { id: 'fulltext', requires: ['settings'], provides: ['fulltext'], ...transition('fulltext') },
    { id: 'ai', requires: ['settings'], provides: ['ai'], ...transition('ai') },
    { id: 'citations', requires: ['settings'], provides: ['citations'], ...transition('citations') },
    { id: 'metrics', requires: ['settings'], provides: ['metrics'], ...transition('metrics') },
    { id: 'notes', requires: ['ai', 'storage'], provides: ['notes'], ...transition('notes') },
    {
      id: 'recommendations',
      requires: ['citations', 'metrics', 'storage'],
      provides: ['recommendations'],
      ...transition('recommendations'),
    },
    // 13 的接入面：不是 SERVICE_NAMES 里的服务，由本模块单独启动/停止。
    ...(agent
      ? [
          {
            id: 'agent',
            requires: ['identity', 'storage', 'abstract', 'fulltext', 'settings'],
            provides: [],
            async start() {
              await agent.start();
              // agent 的菜单项此时才确定，重新装配一次菜单。
              agent.refreshMenus();
              events.emit('module:started', { moduleId: 'agent' });
              logger.debug('Agent 接入面已启动');
            },
            async stop() {
              await agent.stop();
              events.emit('module:stopped', { moduleId: 'agent' });
              logger.debug('Agent 接入面已停止');
            },
          } satisfies ModuleDefinition,
        ]
      : []),
    {
      id: 'ui',
      requires: [...SERVICE_NAMES],
      start() {
        ui.registerAllWindows();
        events.emit('module:started', { moduleId: 'ui' });
        logger.debug('界面入口已注册');
      },
      stop() {
        ui.unregisterAllWindows();
        events.emit('module:stopped', { moduleId: 'ui' });
      },
    },
  ];

  for (const module of modules) {
    for (const service of module.provides ?? []) {
      if (!container.has(service)) throw new Error(`模块 ${module.id} 声称提供 ${service}，但容器里没有该服务`);
    }
  }
  return modules;
}

/**
 * 落盘后端 + 降级：`Zotero.DataDirectory` 不可用时退回内存后端。
 * 内存后端会丢数据，但不会让插件启动失败；日志里明确说明。
 */
function createBackendWithFallback(
  zotero: RuntimeZotero,
  logger: JobLogger,
  options: FileBackendOptions,
): StorageBackend {
  try {
    return createZoteroFileBackend(zotero, options);
  } catch (error) {
    logger.warn('无法使用落盘存储后端，本次会话改用内存存储（数据不会保留）', {
      error: error instanceof Error ? error.message : String(error),
    });
    return createMemoryStorageBackend({ id: 'memory-fallback' });
  }
}

function appProvenance(ctx: JobContext, note: string) {
  return createProvenance({
    provider: 'app',
    sourceUrl: null,
    fetchedAt: ctx.now(),
    schemaVersion: '1.0.0',
    method: 'local',
    note,
  });
}

/** 收藏夹端口：全部经 storage.collections（只读）+ 只读身份查重。 */
function buildCollectionItemSource(
  storage: StorageService,
  findByIdentifiers: ReturnType<typeof createZoteroLibraryGateway>['findByIdentifiers'],
  defaultLibraryId: number,
): CollectionItemSource {
  return {
    async listItems(collection, options, ctx) {
      const port = storage.collections;
      if (!port) return notFound([], '未接线 storage.collections，无法枚举收藏夹条目');
      return port.listCollectionItems(collection, { includeSubcollections: options.includeSubcollections }, ctx);
    },
    async listContainingCollections(item, ctx) {
      const port = storage.collections;
      if (!port) return notFound([], '未接线 storage.collections，无法判断所属收藏夹');
      return port.memberships(item, ctx);
    },
    async findByWorkIdentity(identity, ctx) {
      const libraryId = identity.item?.libraryId ?? defaultLibraryId;
      const records = await findByIdentifiers(libraryId, {
        doi: identity.doi,
        pmid: identity.pmid,
        arxivId: identity.arxivId,
        openAlexId: identity.openAlexId,
        semanticScholarId: identity.semanticScholarId,
      });
      const first = records[0];
      if (!first) return notFound([], '文库中未找到同标识条目');
      return succeeded(first.ref, appProvenance(ctx, '本地文库标识符匹配'));
    },
  };
}

/** 推荐状态端口：只对已入库条目生效（外部候选没有条目键）。 */
function buildStatePort(prefs: PrefAccess): RecommendationStatePort {
  const store = createPrefsRecommendationStateStore(prefs);
  return {
    async read(work, ctx) {
      if (!work.item) return notFound([], '候选不在文库中，没有可持久化的状态');
      return store.readState(work.item, ctx);
    },
    async write(work, flags, ctx) {
      if (!work.item) return notFound([], '候选不在文库中，状态只保留在本次结果里');
      const outcome = await store.writeState(work.item, flags, ctx);
      if (outcome.status === 'success' || outcome.status === 'partial') {
        return succeeded(flags, appProvenance(ctx, '推荐状态写入 prefs'));
      }
      return notFound([], outcome.note ?? '推荐状态未写入');
    },
  };
}

/** Top 名单每次查询读 prefs，设置窗口改完立即生效。 */
function createLiveTopResolver(prefs: PrefAccess): TopResolver {
  const readList = (): string[] =>
    readJsonPref<Partial<UiPreferences>>(prefs, UI_PREFERENCES_KEY, {}).topJournalList ?? [];
  return {
    resolve(journal) {
      const list = readList();
      return createTopResolver({
        userTop: list.map((title) => ({ issn: null, issnL: null, title })),
        userListLoaded: true,
      }).resolve(journal);
    },
    describe() {
      const list = readList();
      return { userListLoaded: true, externalListLoaded: false, userTopCount: list.length, userRemovedCount: 0 };
    },
  };
}

function readWeights(prefs: PrefAccess): Partial<Record<RecommendationScoreName, number>> {
  return readJsonPref<Partial<Record<RecommendationScoreName, number>>>(prefs, 'recommend.weights', {});
}

/** 组装全部服务与模块；构造阶段不联网、不写库。 */
/**
 * 启动时等待云同步的上限。
 *
 * 云同步会把整份记录打包上传/下载，网盘慢或不可达时可能几十秒；启动路径不能一直等它，
 * 否则菜单、列、设置面板都迟迟不出现。超时后界面照常启动，同步继续在后台进行。
 */
const STARTUP_SYNC_LIMIT_MS = 4000;

/** 条目作用域记录的 key 就是 `库ID/条目键`；引文/期刊记录不属于单条条目，返回 null。 */
function itemRefFromRecordKey(key: string): import('../contracts/identity.js').ItemRef | null {
  const match = /^(\d+)\/([A-Za-z0-9]{1,32})$/.exec(key.trim());
  if (!match) return null;
  const libraryId = Number(match[1]);
  if (!Number.isInteger(libraryId) || libraryId <= 0) return null;
  return { libraryId, itemKey: match[2]! };
}

export function createPaperEnricherApp(options: CompositionOptions): PaperEnricherApp {
  const zotero = options.zotero;
  assertRuntimeCapabilities(zotero);

  const events = createEventBus<AppEvents>();
  const now = options.now ?? (() => new Date().toISOString());
  const logger = createAppLogger({ zotero, level: options.logLevel ?? 'info', now });
 // 确认队列需要独立上下文，因此提前建好工厂（后面的队列/列接线复用同一个）。
 const createJobContextFrom = createJobContextFactory({ logger, events, now });

  const prefs: PrefAccess = options.inMemory ? createMemoryPrefAccess() : createZoteroPrefAccess(zotero);
  /** 「全来源无记录」DOI 负缓存：补全前跳过，避免每轮重复 404。 */
  const doiCache = createDoiNegativeCache(prefs);
  let invalidateMetricColumns = () => {};
  const settings: SettingsStore = options.overrides?.settings ?? createPrefsSettingsStore(prefs, moduleId => { if (moduleId === 'metrics') invalidateMetricColumns(); });
  const preferences = createPrefsUiPreferenceStore(prefs);
  const customSources = createPrefsCustomSourceRegistry(prefs);
  const credentials = createCredentialStore({ zotero, services: options.services });
  const http = options.http ?? createZoteroHttpClient(zotero);
  const doiResolution = createDoiResolutionChecker({ http, prefs });
  const sourceCredentials=createSourceCredentialManager(credentials,settings,http);

  const reader = createZoteroLibraryGateway(zotero);
  const rawBackend: StorageBackend = options.inMemory
    ? createMemoryStorageBackend()
    : createBackendWithFallback(zotero, logger, options.fileBackend ?? {});
  /**
   * 笔记镜像（实验）：把插件补充的记录与设置写成 Zotero 笔记，由 Zotero 自己同步，
   * 不再占 WebDAV 额度。默认关闭，需要在设置里打开。
   *
   * `noteSync` 本身依赖后面才创建的设置/词库服务，所以这里先留一个引用，
   * 等它们就绪后再赋值（Proxy 会在记录写入时调用 `schedule`）。
   */
  const noteSyncEnabled = (): boolean => prefs.get('noteSync.enabled') === true;
  let noteSyncRef: ReturnType<typeof createNoteSync> | null = null;
  // 用 Proxy 而不是展开对象：后端可能是带原型方法/访问器的实例，展开会丢失它们。
  const backend: StorageBackend = new Proxy(rawBackend, {
    get(target, property, receiver) {
      if (property === 'putRecord') {
        return async (record: Parameters<StorageBackend['putRecord']>[0]) => {
          const result = await target.putRecord(record);
          // 摘要正文写在 abstractNote 字段里（Zotero 自己同步），笔记里不存 → 变更后无需推送。
          // 其它记录把 {kind,key} 交给同步层：只重建受影响的那条笔记，不再全库重算。
          if (record.kind !== 'abstract') noteSyncRef?.schedule(undefined, { kind: record.kind, key: record.key });
          // 只有插件真正写过数据的条目才重算列值（浏览文库不会触发任何读取）。
          const ref = itemRefFromRecordKey(record.key);
          if (ref) itemColumns.invalidate([ref]);
          return result;
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  /**
   * 当前启用的引文来源 id，供 storage 判断「待续抓」时排除已停用的来源。
   *
   * 直接读 prefs 而不是走异步 SettingsStore：条目的列值会逐条读取摘要，
   * 这里必须同步且便宜。未保存过设置时按默认来源处理。
   */
  const activeCitationProviderIds = (() => {
    let lastRaw = '';
    let lastValue: readonly string[] = DEFAULT_CITATION_PROVIDER_IDS;
    let initialized = false;
    return (): readonly string[] => {
      const stored = readJsonPref<{
        fields?: Array<{ field: string; enabled?: boolean; providers?: Parameters<typeof enabledProviders>[0]['providers'] }>;
      } | null>(prefs, 'settings.citations', null);
      const raw = stored ? JSON.stringify(stored) : '';
      if (initialized && raw === lastRaw) return lastValue;
      initialized = true;
      lastRaw = raw;
      if (!stored) {
        lastValue = DEFAULT_CITATION_PROVIDER_IDS;
        return lastValue;
      }
      const field = stored.fields?.find(entry => entry.field === 'citations');
      lastValue = !field || field.enabled === false
        ? []
        : enabledProviders({ ...(field as Parameters<typeof enabledProviders>[0]) }).map(provider => provider.id);
      return lastValue;
    };
  })();

  const storageServices = createStorageServices({ reader, writer: reader, backend, activeCitationProviders: activeCitationProviderIds });
  const identity = options.overrides?.identity ?? storageServices.identity;
  const storage = withStorageStores(options.overrides?.storage ?? storageServices.storage, {
    collections: createCollectionQuery(zotero),
    recommendationState: createPrefsRecommendationStateStore(prefs),
    metrics: createBackendMetricsStore(backend),
  });

  /**
   * 一次性迁移台账：统一记录“哪些启动迁移做过 / 试过”，替代散落的 prefs 布尔。
   *
   * 存储优先级（v1.7.0）：
   * - storage 提供 `state` 标记时用它 —— 记录随插件数据跨设备同步；
   * - 否则退回 prefs 单条 JSON（旧版本兼容 / 降级路径）。
   *
   * 兼容策略：旧 prefs 键继续写（降级回旧版本时不会重复执行），读取时旧键优先；
   * 旧键为 true 时把该迁移采纳进台账，避免升级后重跑一次全量迁移。
   */
  const migrations = createMigrationLedger({
    store: storage.state
      ? createStorageLedgerStore({
          state: storage.state,
          createContext: () => createJobContextFrom('migration-ledger', new AbortController().signal),
        })
      : createPrefLedgerStore(prefs),
    now,
  });
  const runMigrationOnce = async (
    id: string,
    legacyKey: string,
    action: () => Promise<void> | void,
  ): Promise<boolean> => {
    if (prefs.get(legacyKey) === true) {
      if (!(await migrations.applied(id))) await migrations.markApplied(id);
      return false;
    }
    return migrations.runOnce(id, async () => {
      await action();
      prefs.set(legacyKey, true);
    });
  };

  /** 打开系统浏览器：两条通道依次尝试，并把失败写进日志（不静默）。 */
  const openInSystemBrowser=(url:string):boolean=>{
   try{institutionAccess.openUrl(url);return true}catch(first){
    try{(zotero as unknown as {launchURL?:(value:string)=>void}).launchURL?.(url);return true}
    catch(second){
     try{logger.warn('打开系统浏览器失败',{error:String((second as Error)?.message??second),first:String((first as Error)?.message??first)})}catch{}
     return false
    }
   }
  };
  const cstVault=createCstVault(prefs,()=>cstNativeCipher(zotero));
  const cst=createCstBatch({prefs,vault:cstVault,gateway:createCstNativeGateway(zotero,cstVault,{backgroundOnly:readJsonPref<boolean>(prefs,'fulltext.backgroundOnly',true)!==false,openExternal:(url:string)=>{openInSystemBrowser(url)},prepareHandoff:async()=>{/* 默认不接管 Connector：避免浏览器端保存报错 */},waitForHandoff:(itemKey:string)=>waitForHandoff(itemKey),showHandoffWindow:(payload:{title:string;doi:string|null;itemKey?:string;openInBrowser:()=>void;pdfCount:()=>number})=>{try{openHandoffWindow(zotero,{...payload,subscribeImported:()=>()=>{}})}catch{}},blocked:{load:()=>{const KEY='fulltext.cstcloud.blockedPublishers';const saved=readJsonPref<string[]>(prefs,KEY,[])??[];// 一次性预置：Elsevier 的 Turnstile 在 Zotero 内置浏览器被 CSP 拦截，永远过不了。
// 只合并一次，之后尊重用户点「验证」得到的真实结果。
if(readJsonPref<boolean>(prefs,'fulltext.cstcloud.blockedSeededV1',false)!==true){const merged=[...new Set([...saved,'elsevier'])];writeJsonPref(prefs,KEY,merged);writeJsonPref(prefs,'fulltext.cstcloud.blockedSeededV1',true);return merged}return saved},save:(list:string[])=>writeJsonPref(prefs,'fulltext.cstcloud.blockedPublishers',list)}}),
    selected:()=> (zotero.getMainWindow?.()?.ZoteroPane?.getSelectedItems?.()??[]).filter(i=>isSupportedItemType(i.itemType)&&!i.deleted).map(i=>({libraryId:i.libraryID,itemKey:i.key})),
    currentCollection:()=>{const c=zotero.getMainWindow?.()?.ZoteroPane?.getSelectedCollection?.();return c&&typeof c!=='number'?{libraryId:c.libraryID,collectionKey:c.key}:null},
    list:async (collection:import('../contracts/identity.js').CollectionRef)=>{const result=await storage.collections!.listCollectionItems(collection,{includeSubcollections:true},createJobContext('cst-collection',new AbortController().signal));if(result.error)throw Error('收藏夹读取失败');return result.value??[]},
  });
  const connectorHandoff=createConnectorHandoff(zotero,prefs);
  const institutionAccess=createInstitutionAccess(prefs,zotero,cst as unknown as import('../ui/cst-access.js').CstAccess,connectorHandoff);
  let unbindStagingWatcher: (()=>void)|undefined;
  // 启动即确保「全文待合并」虚拟收藏夹存在，用户不需要等第一次导入才看到。
  void (async () => {
    try {
      const result = await ensureStagingSearchDetailed(zotero, 1);
      if (result.error) zotero.debug?.(`[paper-enricher] staging search failed: ${result.error}`);
      // 每次启动都清一次“已合并/文件丢失”的残留，避免虚拟收藏夹里留下打不开的旧记录。
      try {
        const merged = await clearMergedStagingTags(zotero, 1);
        if (merged > 0) zotero.debug?.(`[paper-enricher] staging merged cleanup cleared ${merged} item(s)`);
      } catch (error) {
        zotero.debug?.(`[paper-enricher] staging merged cleanup failed: ${String((error as Error)?.message ?? error)}`);
      }
      // 合并完成即刻生效：监听条目修改，附件一有父条目就摘掉标签。
      unbindStagingWatcher = createStagingMergeWatcher(zotero);
      // TODO(0.7.0 删除本段)：一次性迁移，把历史遗留的「全文待合并」条目移出。
      // 版本闸门保证后续版本不再执行，即使忘了删也不会反复清空。
      const migrationVersion = options.pluginVersion ?? '';
      const migrationAllowed = migrationVersion.startsWith('0.6.');
      if (migrationAllowed && readJsonPref<boolean>(prefs, 'fulltext.stagingClearedV1', false) !== true) {
        const cleanup = await clearAllStagingTags(zotero, 1);
        if (cleanup.error) {
          zotero.debug?.(`[paper-enricher] staging cleanup failed: ${cleanup.error}`);
        } else {
          writeJsonPref(prefs, 'fulltext.stagingClearedV1', true);
          zotero.debug?.(`[paper-enricher] staging cleanup cleared ${cleanup.cleared} item(s)`);
        }
      }
    } catch (error) {
      zotero.debug?.(`[paper-enricher] staging startup crashed: ${String((error as Error)?.message ?? error)}`);
    }
  })();
  const gateway = createZoteroFulltextGateway(zotero);
  const pdfIssues=createPdfIssueStore(prefs);
  const readPdfLayout=createPdfReferenceLayoutSource(zotero,undefined,createPdfMismatchHandler(zotero,storage,pdfIssues),createPdfVerificationRecorder(zotero,pdfIssues),createPdfVerificationLookup(zotero,pdfIssues));
  const manualReferenceOrder=createManualReferenceOrder(storage,zotero,undefined,prefs);
  const manualAffiliationList=createManualAffiliationList(storage,zotero);
  // 待确认 PDF 进队列：补全不再因为弹窗而停下，窗口一个一个弹。
  const pdfConfirmationQueue=createPdfConfirmationQueue({
    ask:createPdfIdentityPrompt(zotero),
    createContext:id=>createJobContextFrom(id,new AbortController().signal),
    onSettled:(task,outcome,error)=>{
      if(error)logger.warn('待确认 PDF 处理失败',{item:task.item,error:error instanceof Error?error.message:String(error)});
      else if(outcome?.message)logger.info('待确认 PDF 已处理',{item:task.item,message:outcome.message});
    },
    onDeferred:(task,position)=>{logger.info('PDF 待确认：稍后处理，已重新排队',{item:task.item,position});},
  });
  const pdfIdentity=createPdfIdentityWorkflow(zotero,storage,gateway,readPdfLayout,pdfIssues,undefined,pdfConfirmationQueue);
  const pdfText: PdfTextSource = createPdfTextSource(gateway,{guardedExtract:pdfIdentity.guardExtract,preferredAttachment:(item)=>readPreferredPdf(zotero,pdfIssues,item)});
  const fetcher = createZoteroFileFetcher(zotero);

  const sourceSettings = withSourceCredentials(settings,sourceCredentials);
  /** 中文通道的来源设置：停掉海外内置来源，保留自定义来源、本地 PDF 与用户顺序。 */
  const chinaSettings = createChinaRouteSettings(sourceSettings, { abstract: defaultAbstractProviders, affiliation: defaultAffiliationProviders });
  const abstractBase =
    options.overrides?.abstract ?? createAbstractService({
      http,
      settings: sourceSettings,
      storage,
      customSources,
      resolveCredential: (ref) => credentials.resolve(ref),
      pdfText,
    });
  const abstract = options.overrides?.abstract ?? createRouteAwareAbstract(abstractBase, createAbstractService({
      http,
      settings: chinaSettings,
      storage,
      customSources,
      resolveCredential: (ref) => credentials.resolve(ref),
      pdfText,
    }));

  const affiliationBase =
    options.overrides?.affiliation ?? createAffiliationService({
      http,
      settings: sourceSettings,
      customSources,
      resolveCredential: (ref) => credentials.resolve(ref),
      pdfText,
      store: storage.affiliations ? {
        async read(item, ctx) {
          if (!ctx) throw new Error('机构存储缺少任务上下文');
          const result = await storage.affiliations!.readAffiliation(item, ctx);
          if (result.status === 'failed' || result.status === 'cancelled') throw new Error(result.error?.message ?? '机构读取失败');
          return result.value;
        },
        async write(item, value, ctx) {
          if (!ctx) throw new Error('机构存储缺少任务上下文');
          const result = await storage.affiliations!.writeAffiliation(item, value, ctx);
          if (!result.value || !['written', 'skipped'].includes(result.value.status)) throw new Error(result.error?.message ?? result.value?.reason ?? '机构保存失败');
        },
      } : undefined,
    });
  const affiliation = options.overrides?.affiliation ?? createRouteAwareAffiliation(affiliationBase, createAffiliationService({
      http,
      settings: chinaSettings,
      customSources,
      resolveCredential: (ref) => credentials.resolve(ref),
      pdfText,
      store: storage.affiliations ? {
        async read(item, ctx) {
          if (!ctx) throw new Error('机构存储缺少任务上下文');
          const result = await storage.affiliations!.readAffiliation(item, ctx);
          if (result.status === 'failed' || result.status === 'cancelled') throw new Error(result.error?.message ?? '机构读取失败');
          return result.value;
        },
        async write(item, value, ctx) {
          if (!ctx) throw new Error('机构存储缺少任务上下文');
          const result = await storage.affiliations!.writeAffiliation(item, value, ctx);
          if (!result.value || !['written', 'skipped'].includes(result.value.status)) throw new Error(result.error?.message ?? result.value?.reason ?? '机构保存失败');
        },
      } : undefined,
    }));

  const fulltextBase =
    options.overrides?.fulltext ??
    createFulltextService({
      gateway,
      fetcher,
      http,
      settings,
      config: {
        allowNetwork: true,
        // 附件始终由 Zotero 管理：本插件不创建附件。
        allowZoteroAttachmentCreation: false,
        automaticResolvers: false,
        probeTextLayer: false,
        useSettings: true,
        customSources: customSources.list('fulltext'),
        resolverMethods: ['doi', 'url', 'oa', 'custom'],
        resolveCredentialHeaders: (source) => {
          if (!source.credentialRef) return null;
          const headers: Record<string, string> = {};
          for (const [key, value] of Object.entries(source.headers ?? {})) {
            if (value.includes('$credential')) headers[key] = value;
          }
          return Object.keys(headers).length ? headers : null;
        },
      },
    });

  const fulltext = options.overrides?.fulltext ?? createRouteAwareFulltext(fulltextBase, async () => (await customSources.list('fulltext')).length > 0);

  const citationSource = options.overrides?.citations ?? createRouteAwareCitations(createCitationsService({
      storage,
      settings:sourceSettings,
      http,
      credentials: { resolve: (ref: string) => credentials.resolve(ref) },
      rateLimiter: createRateLimiter({ minIntervalMs: 1100, blockDurationMs: 60_000 }),
    }));
  const citations=options.overrides?.citations??withPdfReferenceOrder(citationSource, storage, gateway, {readLayout:readPdfLayout,preferredAttachment:(item)=>readPreferredPdf(zotero,pdfIssues,item),match:createReferenceDoiMatcher({http,credential:async provider=>{const ref=await sourceCredentials.activeRef(provider,null);return ref?credentials.resolve(ref):null}})});

  const metrics =
    options.overrides?.metrics ??
    createLiveMetrics({
      fallback: createPublicMetricsProvider(createScriptPublicMetricsLoader(options.services)),
      cache: createJournalCatalog({ backend }),
      storage,
      sources: field => customSources.list(field),
      settings,
      http,
      resolveCredential: ref => credentials.resolve(ref),
      top: createLiveTopResolver(prefs),
    });

  const storedPrefs = readJsonPref<Partial<UiPreferences>>(prefs, UI_PREFERENCES_KEY, {});
  const aiView = storedPrefs.aiConfig;
  const ai =
    options.overrides?.ai ??
    createAiService({
      http,
      credentialProvider: createAiCredentialProvider(credentials),
      config:
        aiView && aiView.baseUrl.trim() && aiView.model.trim()
          ? {
              providerId: aiView.providerId,
              baseUrl: aiView.baseUrl,
              model: aiView.model,
              timeoutMs: aiView.timeoutMs,
              maxConcurrency: aiView.maxConcurrency,
              contextLimitTokens: aiView.contextLimitTokens,
              credential: aiView.credentialRef ? { credentialId: aiView.credentialRef } : null,
            }
          : null,
    });

  const notes =
    options.overrides?.notes ??
    createNotesService({
      ai,
      storage,
      extra: storage.extra ? createNotesExtraFieldStore(storage.extra) : null,
      contextLimitTokens: aiView?.contextLimitTokens ?? null,
      maxInputCharacters: storedPrefs.usageLimitCharacters ?? null,
    });

  const defaultLibraryId = zotero.Libraries?.userLibraryID ?? 1;
  const recommendations =
    options.overrides?.recommendations ??
    createRecommendationsService({
      citations: withSavedCitationGraphs(citations, storage),
      metrics,
      storage,
      collections: buildCollectionItemSource(storage, reader.findByIdentifiers, defaultLibraryId),
      state: buildStatePort(prefs),
      weights: readWeights(prefs),
      // 候选元数据回填：引文来源只给 DOI 时补齐题名/年份/期刊。
      workMetadata: createWorkMetadataFetcher({ http: http ?? createZoteroHttpClient(zotero) }),
    });

  const services: ServiceMap = {
    identity,
    storage,
    settings,
    abstract,
    affiliation,
    fulltext,
    citations,
    metrics,
    ai,
    notes,
    recommendations,
  };

  const container = createServiceContainer();
  for (const name of SERVICE_NAMES) container.register(name, services[name]);
  container.freeze();

  // 首选项面板是 Zotero 加载的 XHTML 片段，脚本跑在 `Cu.Sandbox(window, …)` 里，
  // 拿不到插件的模块作用域，也不能保证能拿到主窗口对象。`Zotero` 单例在所有
  // chrome 窗口之间是同一个对象，所以在它上面挂一个内存句柄，面板脚本从任何
  // 作用域都能取到 services（不落盘、停止时删除）。
  const listAiModelsRaw = createAiModelLister({
    http,
    credentialProvider: createAiCredentialProvider(credentials),
  });
  /** 每个服务商一个凭据槽，切换服务商时各用各的 Key。 */
  const aiCredential = createAiCredentialManager(credentials);
  /** 本地期刊信息目录：同一期刊的指标只查一次。 */
  const journalCatalog = createJournalCatalog({ backend,
    knownJournals: async () => readJsonPref<string[]>(prefs, 'journals.knownTitles', []),
    topJournals: async () => readJsonPref<Partial<UiPreferences>>(prefs, UI_PREFERENCES_KEY, {}).topJournalList ?? [],
  });
  /** 期刊二级窗口：可搜索库内期刊，分区与 IF 只读。 */
  const manualJournalList=createManualJournalList(storage,journalCatalog,zotero);

  /** 内置 Top 名单（生成期常量，随 bundle 内联，不读外部文件）。 */
  const topListCatalog = builtinTopLists();
  /**
   * 名单改动后按新名单重算已保存指标的 Top 标识。
   *
   * Top 是存量数据（指标记录里的 `topJournal` + 一条 Top 伪指标），保存名单本身不会改动它；
   * 不重算就会出现「名单里删掉了，条目上的 TOP 还留着」。这里只写变化过的期刊。
   */
  const reapplyTopFlags = () =>
    reapplyTopFlagsToStorage({
      topTitles:readJsonPref<Partial<UiPreferences>>(prefs, UI_PREFERENCES_KEY, {}).topJournalList??[],
      source: backend,
      resolver: createLiveTopResolver(prefs),
      writeMetrics: (metrics, ctx) => services.storage.writeMetrics(metrics, ctx),
      createContext: (jobId: string) => createJobContext(jobId, new AbortController().signal),
      logger: logger.child('top-list'),
    }).then((outcome) => {
      if (outcome.updated > 0) invalidateMetricColumns();
      return outcome;
    });
  // 面板只拿得到脱敏后的凭据标签，实际引用从已保存的偏好里取。
  const listAiModels = (baseUrl: string, credentialRef: string | null) => {
    const saved = readJsonPref<Partial<UiPreferences>>(prefs, UI_PREFERENCES_KEY, {});
    const ref = credentialRef ?? saved.aiConfig?.credentialRef ?? null;
    return listAiModelsRaw(baseUrl, ref);
  };
  /**
   * 设置里保存 AI 配置后，让正在运行的 AI 服务立刻改用新配置。
   * 否则要重启 Zotero 才会读到头一次填的密钥。
   */
  const applyAiConfig = (): void => {
    const configure = (ai as unknown as { configure?: (next: unknown) => unknown }).configure;
    if (typeof configure !== 'function') return;
    const view = readJsonPref<Partial<UiPreferences>>(prefs, UI_PREFERENCES_KEY, {}).aiConfig;
    try {
      configure(
        view && view.baseUrl.trim() && view.model.trim()
          ? {
              providerId: view.providerId,
              baseUrl: view.baseUrl,
              model: view.model,
              timeoutMs: view.timeoutMs,
              maxConcurrency: view.maxConcurrency,
              contextLimitTokens: view.contextLimitTokens,
              credential: view.credentialRef ? { credentialId: view.credentialRef } : null,
            }
          : null,
      );
    } catch (error) {
      logger.warn('应用 AI 配置失败', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  const cloudState = createCloudSyncState(zotero);
  /** 设置/界面偏好的同步通道：WebDAV 与 Zotero 笔记共用这一份 capture/apply 逻辑。 */
  const settingsSyncData = createCloudSyncData({ settings, preferences,
    context: () => createJobContext('cloud-sync', new AbortController().signal),
    onApplied: () => {
      applyAiConfig();
      invalidateMetricColumns();
    },
  });
  /**
   * 开关打开时，设置类数据改由笔记承载，WebDAV 侧不再采集它们：
   * 采集为空 + 云端旧快照仍保留这些键 → 三方合并会把它们判为「本机已删」，随同步一起删掉。
   */
  const settingsForCloud = {
    capture: async () => (noteSyncEnabled() ? {} : settingsSyncData.capture()),
    apply: async (data: Parameters<typeof settingsSyncData.apply>[0], expected: Parameters<typeof settingsSyncData.apply>[1]) => {
      if (noteSyncEnabled()) return;
      await settingsSyncData.apply(data, expected);
    },
  };
  const cloudSync = createCloudSync({
    prefs,
    expanded: true,
    state: cloudState,
    local: combineSyncData(settingsForCloud, createCloudRecordData({ backend, mapping: createSyncLibraryMapping(zotero), state: cloudState, now })),
    connect: async () => createCloudWebDav(zotero, await readZoteroWebDav(zotero), 'head-v3.json'),
    now,
  });
  // 设置服务已就绪，这里补上笔记镜像的实例（上面只留了引用）。
  const noteSync = createNoteSync({
    zotero, backend: rawBackend, now,
    enabled: noteSyncEnabled,
    settings: settingsSyncData,
    state: {
      read: async key => readJsonPref<unknown>(prefs, `noteSync.${key}`, null),
      write: async (key, value) => writeJsonPref(prefs, `noteSync.${key}`, value),
    },
  });
  noteSyncRef = noteSync;
  /**
   * 一次性的迁移：把设置写进库级笔记，并把 WebDAV 快照里的设置键删掉。
   * 是否已经做过由调用方的迁移台账（`note-sync-webdav-settings`）判断，失败下次重试。
   */
  const migrateSettingsToNotes = async (): Promise<{ note: boolean; pruned: number }> => {
    if (!noteSync) return { note: false, pruned: 0 };
    // 记录 + 设置一起写进笔记（同一套合并逻辑），再把 WebDAV 上的设置键删掉。
    // 这是一次性迁移：要把已有记录全部写成笔记，所以用完整推送。
    await noteSync.pushAll();
    const pruned = cloudSync
      ? await cloudSync.pruneWhere(key => key.startsWith('ui:') || key.startsWith('module:') || key.startsWith('term:') || key.startsWith('alias:') || key === 'pending')
      : { removed: 0, bytes: 0 };
    // ?????????????????????? store.json ???????????????
    if (cloudSync && pruned.removed) await cloudSync.sync(false, 'local');
    return { note: true, pruned: pruned.removed };
  };
  /**
   * ??????????????????????
   * ?? = ???? + ???????????????????+ ?? WebDAV ???
   * ?? = ?????????????????????
   */
  /**
   * ?????? WebDAV ?????????????checkpoint / backup / carry / prune??
   * ?????????????????????????????????????
   */
  const cleanupLegacySyncState = async (): Promise<string[]> => {
    const dir = joinLocalPath(zotero.DataDirectory?.dir ?? '', 'paper-enricher');
    const removed: string[] = [];
    for (const name of ['cloud-sync-v2-checkpoint.json', 'cloud-sync-v2-backup.json', 'cloud-sync-v2-carry.json', 'cloud-sync-v2-prune.json']) {
      try {
        const file = zotero.File?.pathToFile?.(joinLocalPath(dir, name)) as { exists?(): boolean; remove?(recursive: boolean): void } | undefined;
        if (file?.exists?.()) { file.remove?.(false); removed.push(name); }
      } catch { /* ????????? */ }
    }
    return removed;
  };

  const cloudSyncSettings = noteSync ? {
    note: {
      enabled: () => noteSync.enabled(),
      setEnabled: async (value: boolean) => {
        prefs.set('noteSync.enabled', value);
        if (!value) return { migrated: false, pruned: 0 };
        let migrated = { note: false, pruned: 0 };
        // 台账保证只迁移一次；首次启用时执行完整推送 + 清理 WebDAV 设置键。
        await runMigrationOnce('note-sync-webdav-settings', 'noteSync.webdavSettingsCleared', async () => {
          migrated = await migrateSettingsToNotes();
        });
        // WebDAV ????? PDF???????????????????????
        cloudSync?.setEnabled(false);
        return { migrated: migrated.note, pruned: migrated.pruned };
      },
    },
  } : undefined;
  /** 打开一个不依赖选中条目的窗口（设置里的按钮用）。 */
  const openExtraWindow = (kind: 'journals' | 'topJournals', id: string, label: string): void => {
    const main = zotero.getMainWindow?.() ?? null;
    if (!main) return;
    void ui
      .openWindow(
        {
          id,
          label,
          window: kind,
          contexts: ['item'],
          order: 0,
          scopeFrom: 'context',
          description: label,
        },
        main,
        'item',
        false,
      )
      .catch((error: unknown) => {
        logger.error('打开窗口失败', {
          window: kind,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const paneHandle = {
    storageBackend: backend.id,
    /** 笔记镜像的三个维护动作；设置里的按钮与后续 UI 直接用。 */
    noteSync: {
      enabled: () => noteSync?.enabled() ?? false,
      push: () => noteSync?.push(),
      /** 设置里的「完整推送」：忽略增量脏集合，重写全部笔记。 */
      pushAll: () => noteSync?.pushAll() ?? Promise.resolve(null),
      pull: () => noteSync?.pull(),
      cleanup: () => noteSync?.cleanup() ?? Promise.resolve(0),
      /** 清理无归属记录（条目已删/被合并、或作品从不在库）。 */
      purgeOrphans: () => noteSync?.purgeOrphans() ?? Promise.resolve({ removed: 0, byKind: {} }),
      /** 把设置写进库级笔记，并把 WebDAV 上的设置数据删掉（一次性迁移）。 */
      migrateSettings: () => migrateSettingsToNotes(),
    },
    openExternal:(url:string)=>institutionAccess.openUrl(url),
    institutionAccess,
    connectorHandoff,
    cloudSyncSettings,
    services,
    preferenceStore: preferences,
    // 键名必须与面板脚本读取的一致（settings-pane.ts 读 app.listModels）。
    listModels: listAiModels,
    aiCredential,
    sourceCredentials,
    applyAiConfig,
    /** 打开「期刊信息」窗口（设置里的按钮调用）。 */
    openJournalsWindow: (): void => {
      openExtraWindow('journals', 'pe-journals', '期刊信息');
    },
    /** 打开「Top 期刊名单」窗口。 */
    openTopJournalsWindow: (): void => {
      openExtraWindow('topJournals', 'pe-top-journals', 'Top 期刊名单');
    },
  };
  const sharedZotero = zotero as unknown as Record<string, unknown>;
  sharedZotero.paperEnricherApp = paneHandle;

  const createJobContext = createJobContextFrom;
  const queue = createJobQueue({ logger: logger.child('queue'), events, now });

  const itemColumns = createItemTreeColumns({
    zotero,
    services,
    logger: logger.child('item-columns'),
    pluginID: options.pluginID ?? 'paper-enricher@local.research',
    createContext: (jobId: string) => createJobContext(jobId, new AbortController().signal),
  });

  invalidateMetricColumns = () => itemColumns.invalidate();
  const disabled = new Set(options.disabledModules ?? []);
  if (options.agent?.settings) writeAgentSettings(prefs, options.agent.settings);
  const agentIntegration: AgentIntegration | null = disabled.has('agent')
    ? null
    : createAgentIntegration({
        zotero,
        services,
        queue,
        logger,
        prefs,
        backend,
        credentialStore: credentials,
        pluginVersion: options.pluginVersion ?? '0.3.108',
        contractsVersion: CONTRACTS_VERSION,
        pdfText,
        now,
        socketFactory: options.agent?.socketFactory,
        discoveryWriter: options.agent?.discoveryWriter,
        discoveryDirectory: options.agent?.discoveryDirectory,
        instanceId: options.agent?.instanceId,
        promptService: options.agent?.promptService,
      });

  const ui = createUiBridge({
    // 插件自带的「查找全文」：条目 / 收藏夹 / 文库范围，原生「查找全文」不受影响。
    fulltextAction: (refs, _scope) => {
      void (async () => {
        const items: RuntimeItem[] = [];
        for (const ref of refs) {
          const loaded = await zotero.Items?.getByLibraryAndKeyAsync?.(ref.libraryId, ref.itemKey);
          const item = Array.isArray(loaded) ? loaded[0] : loaded;
          if (!item || item.deleted || item.itemType !== 'journalArticle') continue;
          items.push(item);
        }
        if (!items.length) return;
        await runFulltextMenuFlow(
          zotero,
          institutionAccess,
          createJobContext,
          prefs,
          items,
          (doi, signal) => doiResolution.check(doi, signal),
        );
      })().catch((error: unknown) => {
        zotero.logError?.(error);
      });
    },
    zotero,
    services,
    preferences,
    logger: logger.child('ui'),
    pdfText,
    verifyPdf:pdfIdentity.verifyItem,
    preferredPdf:(item:import('../contracts/identity.js').ItemRef)=>readPreferredPdf(zotero,pdfIssues,item),
    createContext: (jobId, signal, onProgress) => createJobContext(jobId, signal ?? new AbortController().signal,onProgress),
    extraTools: () => agentIntegration?.menuItems ?? [],
    cnSearchProxy: (url: string) => applyInstitutionProxy(institutionAccess.read(), url),
    extraWindowArgs: () =>
      ({
        // 补全窗口：展开条目时校验 DOI 能否真正解析（doi.org handle API，结果缓存）。
        checkDoi:(doi:string)=>doiResolution.check(doi),
        sortReferences:manualReferenceOrder,
        editAffiliations:manualAffiliationList,
      editJournals:manualJournalList,
        fetchCitationEdges:citationSource.fetchEdges,
        orderReferenceList:citations.fetchEdges,
        readPdfIssue:pdfIdentity.readIssue,
        readPdfVerified:(item:import('../contracts/identity.js').ItemRef)=>readPdfVerified(zotero,pdfIssues,item),
        resolvePdfIssue:pdfIdentity.resolveIssue,
        cloudSyncSettings,
        sourceCredentials,
        institutionAccess,
        openExternal:paneHandle.openExternal,
        ...(agentIntegration
          ? {
              agentContribution: agentIntegration.contribution,
              agentSettings: agentIntegration.settings,
              saveAgentSettings: (patch: Partial<AgentSettings>) => {
                agentIntegration.updateSettings(patch);
              },
            }
          : {}),
        // 「期刊信息」窗口用它读取本地期刊目录。
        catalog: journalCatalog,
            createRecommendationPager: () => {
          const service=recommendations as Partial<ReturnType<typeof createRecommendationsService>>;
          let session=service.createSession?.();
          return {reset(){session=service.createSession?.();},next(request: import('../contracts/recommendations.js').RecommendationRequest,ctx:JobContext){return session?.next(request,ctx)??recommendations.recommend(request,ctx);}};
        },
        headerSelections: createHeaderSelectionStore(prefs),
        doiCache,
        onItemSaved: (item: import('../contracts/identity.js').ItemRef) => itemColumns.invalidate([item]),
        // 「期刊信息」窗口的加入/移出 Top：只改名单偏好 + 同步已存指标的 Top 标识。
        journalTopList: {
          async set(title: string, inList: boolean) {
            const trimmed = title.trim();
            const current = await preferences.read();
            const exists = current.topJournalList.some((value) => value.trim().toLowerCase() === trimmed.toLowerCase());
            if (inList && !exists) {
              await preferences.write({ ...current, topJournalList: [...current.topJournalList, trimmed] });
            } else if (!inList && exists) {
              await preferences.write({
                ...current,
                topJournalList: current.topJournalList.filter((value) => value.trim().toLowerCase() !== trimmed.toLowerCase()),
              });
            }
            return reapplyTopFlags();
          },
        },
        // 「Top 期刊名单」窗口用它一键并入内置名单。
        topLists: topListCatalog,
        // 保存名单后按新名单重算已保存指标的 Top 标识（返回值用于状态行）。
        applyTopList: () => reapplyTopFlags(),
        // 「期刊信息」窗口的删除 / 一键清除：只删插件自己的期刊记录（store 里的 metrics 记录）。
        journalMaintenance: createJournalMaintenance({
          backend,
          onChanged: () => invalidateMetricColumns(),
        }),
      }) as Record<string, unknown>,
  });

  const registry = createModuleRegistry();
  const agentHooks = agentIntegration
    ? {
        start: () => agentIntegration.start(),
        stop: () => agentIntegration.stop(),
        refreshMenus: () => {
          ui.unregisterAllWindows();
          ui.registerAllWindows();
        },
      }
    : null;
  for (const module of moduleDefinitions(container, logger, events, ui, agentHooks)) {
    if (disabled.has(module.id)) continue;
    registry.register(module);
  }

  let started = false;
  /** 每个主窗口的列选择器解绑函数。 */
  const columnPickerBindings = new Map<RuntimeMainWindow, () => void>();

  /**
   * 给窗口挂列选择器分组。
   *
   * 注意：Zotero 的 `plugins.js` 只在**新窗口打开**时回调 `onMainWindowLoad`，
   * 启动时已经存在的窗口不会收到回调，所以 `start()` 里还要对现有窗口补挂一次。
   */
  const bindColumnPicker = (window: RuntimeMainWindow): void => {
    if (columnPickerBindings.has(window)) return;
    try {
      columnPickerBindings.set(window, itemColumns.attachWindow(window));
    } catch (error) {
      logger.warn('列选择器分组挂载失败', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return {
    cloudSync,
    container,
    registry,
    migrations,
    events,
    queue,
    logger,
    services,
    ui,
    journalCatalog,
    itemColumns,
    agent: agentIntegration,
    pdfText,
    createJobContext: (jobId, signal) => createJobContext(jobId, signal),
    async start() {
      if (started) return;
      await Promise.resolve(zotero.initializationPromise);
      void runRequestedGoDiagnostic(zotero,async()=>{
        const saved=await preferences.read();
        return listAiModels('https://opencode.ai/inference/go/openai/v1',saved.aiConfig.credentialRef);
      },options.services).catch(()=>{});
      // 启动各阶段耗时写进调试日志：卡顿时可直接看出是存储、云同步还是模块启动慢。
      const clock = (): number => Date.now();
      const t0 = clock();
      // Pull before mounting UI, including installation into an already running Zotero.
      // 但不能无限等：云同步会把整份记录打包上传，网盘慢或不可达时会让插件迟迟不出现。
      // 超过 STARTUP_SYNC_LIMIT_MS 就先放行界面，同步继续在后台跑。
      /**
       * 笔记同步的启动工作（从笔记还原 → 首次迁移）**不能阻塞界面**：
       * 首次开启要写上千条笔记，每条都是一次 saveTx，会把启动拖到几十秒甚至更久，
       * 还会让 Zotero 的同步指示器一直亮着。所以放到界面挂好之后，在后台跑。
       */
      const runNoteSyncInBackground = (): void => {
        // 合并条目的笔记归属补正与“笔记同步是否开启”无关：它只修本地记录归属，
        // 所以同步关闭时也要跑一次。
        if (options.inMemory) return;
        void (async () => {
          const startedAt = clock();
          try {
            // 此前合并过的条目：笔记里的宿主 key 还是旧条目的 key（Zotero 合并只改写 HTML 链接，
            // 看不到 base64 里的数据）。先按实际父条目校正，再把记录补回合并后的条目，
            // 否则合并后的条目在插件里会“看不到”原条目的引文/AI 简记/机构数据。
            const repaired = await noteSync.repairMergedNoteHosts();
            if (repaired.repaired || repaired.restored) {
              logger.info('已补正合并条目的笔记归属', { ...repaired, ms: clock() - startedAt });
            }
            if (!noteSync.enabled()) return;
            const pulled = await noteSync.pull();
            if (pulled.applied || pulled.conflicts.length) {
              logger.info('已从 Zotero 笔记还原插件数据', {
                applied: pulled.applied, kept: pulled.kept, conflicts: pulled.conflicts.length, ms: clock() - startedAt,
              });
            }
            await runMigrationOnce('note-sync-webdav-settings', 'noteSync.webdavSettingsCleared', async () => {
              const migrated = await migrateSettingsToNotes();
              logger.info('设置已迁到 Zotero 笔记', { ...migrated, ms: clock() - startedAt });
            });
            // 启动时不再做全量推送：平时只推变化的那几条笔记；
            // 需要重建全部笔记（笔记缺失、旧格式残留）时，用设置里的「完整推送」按钮。
            // 一次性清理历史遗留的无归属记录（条目已删/被合并、或作品从不在库）。
            await runMigrationOnce('note-sync-legacy-state', 'noteSync.legacyStateCleared', async () => {
              const removed = await cleanupLegacySyncState();
              logger.info('已清理历史遗留的同步状态', { removed, ms: clock() - startedAt });
            });
            await runMigrationOnce('note-sync-orphans', 'noteSync.orphansPurged', async () => {
              const purged = await noteSync.purgeOrphans();
              logger.info('已清理无归属记录', { ...purged, ms: clock() - startedAt });
            });
          } catch (error) {
            logger.warn('笔记同步后台任务失败，已跳过', { error: error instanceof Error ? error.message : String(error) });
          }
        })();
      };
      if (!options.inMemory && cloudSync) {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const timeout = new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), STARTUP_SYNC_LIMIT_MS);
          (timer as { unref?: () => void }).unref?.();
        });
        const result = await Promise.race([
          cloudSync
            .start(noteSync?.enabled() ? 'local' : undefined)
            .then(() => 'done' as const)
            .catch((error: unknown) => {
              logger.warn('云同步启动失败，界面照常启动', {
                error: error instanceof Error ? error.message : String(error),
              });
              return 'failed' as const;
            }),
          timeout,
        ]);
        if (timer) clearTimeout(timer);
        if (result === 'timeout') {
          logger.warn('云同步未在启动时限内完成，界面先启动，同步在后台继续', { limitMs: STARTUP_SYNC_LIMIT_MS });
        }
      }
      const tCloud = clock();
      await registry.startAll({ services: container, logger });
      const tModules = clock();
      itemColumns.register();

      // 不再接管 Connector：钩子会让浏览器端保存 PDF 报错。
 if(false&&!options.inMemory)connectorHandoff.bind();
      // 条目被彻底删除（含"合并重复条目"）后，清理它留下的无归属记录。
      if (!options.inMemory) {
        const notifier = (zotero as unknown as {
          Notifier?: {
        registerObserver?(
          observer: { notify(event: string, type: string, ids?: unknown, extraData?: unknown): void },
          types: string[],
        ): unknown;
      };
        }).Notifier;
        try {
          notifier?.registerObserver?.({
            notify(event, type, ids) {
              if (type !== 'item') return;
              // 新增条目：先清掉它的列值缓存（不主动读取），等插件真正处理时再算。
              if (event === 'add') {
                const refs = [];
                for (const id of Array.isArray(ids) ? ids : []) {
                  const item = typeof id === 'number' ? zotero.Items?.get?.(id) : null;
                  if (item && typeof item.libraryID === 'number') {
                    refs.push({ libraryId: item.libraryID, itemKey: String(item.key) });
                  }
                }
                if (refs.length) itemColumns.invalidate(refs);
              }
              // 标签改动（含插件写入的作者关键词、用户手动改标签）只重画可见行：
              // 关键词列直接读条目标签，不需要重新读取任何记录。
              if (event === 'modify') itemColumns.refresh();
              // 条目新增/删除/移入回收站都会让条目索引过期：先失效，再按需清理无归属记录。
              noteSyncRef?.invalidateIndex?.();
              // 回收站（trash）保留数据，只有彻底删除（delete / erase）才清理。
              if (event !== 'delete') return;
              noteSyncRef?.schedulePurge();
            },
          }, ['item']);
        } catch (error) {
          logger.warn('注册条目删除监听失败，无归属记录需手动清理', { error: error instanceof Error ? error.message : String(error) });
        }
      }
      // 启动时已经打开的主窗口不会收到 onMainWindowLoad，这里补挂。
      for (const window of zotero.getMainWindows?.() ?? []) bindColumnPicker(window);
      started = true;
      // 尝试标记只用于诊断“试过但没成功”，保留 90 天；已应用的迁移永久保留。
      try {
        const cutoff = new Date(Date.parse(now()) - 90 * 24 * 60 * 60 * 1000).toISOString();
        const prunedAttempts = await migrations.pruneAttemptedBefore(cutoff);
        if (prunedAttempts) logger.debug('已清理过期迁移尝试标记', { pruned: prunedAttempts, cutoff });
      } catch (error) {
        logger.warn('清理迁移尝试标记失败，下次启动重试', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      // 一次性迁移的完成/尝试情况：排障时先看这一条，不必逐个 grep prefs。
      const ledger = await migrations.snapshot();
      logger.debug('一次性迁移台账', {
        applied: Object.keys(ledger.applied),
        attemptedOnly: Object.keys(ledger.attempted).filter((id) => !(id in ledger.applied)),
      });
      logger.debug('启动耗时', {
        cloudSyncMs: tCloud - t0,
        modulesMs: tModules - tCloud,
        columnsMs: clock() - tModules,
        totalMs: clock() - t0,
      });
      // 撤销快照/审计日志清理放到界面起来之后再做：它要整份读写 store，不能挤在启动路径上。
      if (typeof setTimeout === 'function') {
        // 一次性清除历史遗留的 AI 关键词索引记录（0.4.24 起只保留作者关键词）。
        setTimeout(() => {
          void (async () => {
            try {
              await runMigrationOnce('keyword-index-purged', 'keywordIndexPurged', async () => {
                const rows = await backend.listRecords('keyword_index');
                const keys = rows.map(row => row.key);
                if (keys.length && typeof backend.deleteRecords === 'function') {
                  const removed = await backend.deleteRecords('keyword_index', keys);
                  logger.info('已清除 AI 关键词索引记录', { found: keys.length, removed, ms: clock() - tModules });
                }
              });
            } catch (error) {
              logger.warn('清除 AI 关键词索引记录失败，下次启动重试', {
                error: error instanceof Error ? error.message : String(error),
              });
            }
          })();
        }, 2500).unref?.();
        setTimeout(() => {
          // 只按天清理：整份 store 读写在启动阶段代价太高，一天一次足够。
          const last = prefs.get('retention.lastPruned');
          const lastAt = typeof last === 'string' ? Date.parse(last) : Number.NaN;
          if (Number.isFinite(lastAt) && Date.now() - lastAt < 24 * 60 * 60 * 1000) return;
          prefs.set('retention.lastPruned', now());
          void pruneExpiredHistory({ backend, now, logger: logger.child('retention') });
        }, 3000).unref?.();
        // 笔记同步同样放到界面之后：首次要写上千条笔记，不能挡启动。
        setTimeout(runNoteSyncInBackground, 2000).unref?.();
      } else {
        runNoteSyncInBackground();
      }
    },
    async stop() {

      unbindStagingWatcher?.();
      unbindStagingWatcher=undefined;
      connectorHandoff.dispose();
      cst.dispose();
      await cloudSync?.stop();
      // 先取消在跑的任务，再注销界面，最后逆序停止模块。
      queue.cancelAll('插件正在停用');
      for (const dispose of columnPickerBindings.values()) dispose();
      columnPickerBindings.clear();
      itemColumns.unregister();
      ui.unregisterAllWindows();
      await registry.stopAll({ services: container, logger });
      await backend.close?.();
      events.clear();
      delete sharedZotero.paperEnricherApp;
      started = false;
    },
    state: () => registry.state(),
    onMainWindowLoad(window) {
      ui.registerWindow(window);
      // 列选择器分组是额外增强：失败不能影响窗口装载（否则 PaperEnricherApp 也不会挂上）。
      bindColumnPicker(window);
      // 主窗口上的副本：面板脚本在 sandbox 里可能先探到主窗口再探共享单例。
      (window as unknown as Record<string, unknown>).PaperEnricherApp = paneHandle;
    },
    onMainWindowUnload(window) {
      columnPickerBindings.get(window)?.();
      columnPickerBindings.delete(window);
      ui.unregisterWindow(window);
    },
    menuContributions: () => ({
      item: MENU_CONTRIBUTIONS.filter((entry) => entry.contexts.includes('item')),
      collection: MENU_CONTRIBUTIONS.filter((entry) => entry.contexts.includes('collection')),
      tools: TOOLS_MENU_CONTRIBUTIONS,
    }),
  };
}
