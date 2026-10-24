import { SERVICE_NAMES, type ServiceMap } from '../contracts/index.js';
import { createProvenance } from '../contracts/provenance.js';
import type { HttpClient } from '../contracts/http.js';
import type { JobContext } from '../contracts/jobs.js';
import type { JobLogger, LogLevel } from '../contracts/logging.js';
import type { RecommendationScoreName } from '../contracts/recommendations.js';
import { notFound, succeeded } from '../contracts/results.js';
import type { SettingsStore } from '../contracts/settings.js';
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
import { createAbstractService, createAffiliationService, type PdfTextSource } from '../modules/abstract/index.js';
import { createAiService } from '../modules/ai/index.js';
import { createCitationsService } from '../modules/citations/index.js';
import { createFulltextService } from '../modules/fulltext/index.js';
import { createKeywordsService } from '../modules/keywords/index.js';
import {
  createCustomMetricsProvider,
  createMetricsService,
  createTopResolver,
  type TopResolver,
} from '../modules/metrics/index.js';
import { createNotesService } from '../modules/notes/index.js';
import {
  createRecommendationsService,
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
import { createMemoryPrefAccess, createZoteroPrefAccess, readJsonPref, type PrefAccess } from './adapters/prefs.js';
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
import { createAiCredentialManager } from './ai-credential.js';
import { createJournalCatalog } from './journal-catalog.js';
import { loadBuiltinTopLists } from './top-lists.js';
import { createItemTreeColumns, type ItemTreeColumnHandle } from './item-tree-columns.js';
import { assertRuntimeCapabilities, type RuntimeMainWindow, type RuntimeScope, type RuntimeZotero } from './runtime.js';
import { createUiBridge } from './ui.js';
import { CONTRACTS_VERSION } from '../contracts/version.js';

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
  readonly container: MutableServiceContainer;
  readonly registry: ReturnType<typeof createModuleRegistry>;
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
    { id: 'keywords', requires: ['ai', 'storage'], provides: ['keywords'], ...transition('keywords') },
    {
      id: 'recommendations',
      requires: ['citations', 'keywords', 'metrics', 'storage'],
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

function readAliasEntries(prefs: PrefAccess): Array<{ alias: string; canonical: string }> {
  const stored = readJsonPref<Partial<UiPreferences>>(prefs, UI_PREFERENCES_KEY, {});
  return (stored.journalAliases ?? []).map((entry) => ({ alias: entry.from, canonical: entry.to }));
}

function readWeights(prefs: PrefAccess): Partial<Record<RecommendationScoreName, number>> {
  return readJsonPref<Partial<Record<RecommendationScoreName, number>>>(prefs, 'recommend.weights', {});
}

/** 组装全部服务与模块；构造阶段不联网、不写库。 */
export function createPaperEnricherApp(options: CompositionOptions): PaperEnricherApp {
  const zotero = options.zotero;
  assertRuntimeCapabilities(zotero);

  const events = createEventBus<AppEvents>();
  const now = options.now ?? (() => new Date().toISOString());
  const logger = createAppLogger({ zotero, level: options.logLevel ?? 'info', now });

  const prefs: PrefAccess = options.inMemory ? createMemoryPrefAccess() : createZoteroPrefAccess(zotero);
  const settings: SettingsStore = options.overrides?.settings ?? createPrefsSettingsStore(prefs);
  const preferences = createPrefsUiPreferenceStore(prefs);
  const customSources = createPrefsCustomSourceRegistry(prefs);
  const credentials = createCredentialStore({ zotero, services: options.services });
  const http = options.http ?? createZoteroHttpClient(zotero);

  const reader = createZoteroLibraryGateway(zotero);
  const backend: StorageBackend = options.inMemory
    ? createMemoryStorageBackend()
    : createBackendWithFallback(zotero, logger, options.fileBackend ?? {});

  const storageServices = createStorageServices({ reader, writer: reader, backend });
  const identity = options.overrides?.identity ?? storageServices.identity;
  const storage = withStorageStores(options.overrides?.storage ?? storageServices.storage, {
    collections: createCollectionQuery(zotero),
    recommendationState: createPrefsRecommendationStateStore(prefs),
    metrics: createBackendMetricsStore(backend),
  });

  const gateway = createZoteroFulltextGateway(zotero);
  const pdfText: PdfTextSource = createPdfTextSource(gateway);
  const fetcher = createZoteroFileFetcher(zotero);

  const abstract =
    options.overrides?.abstract ??
    createAbstractService({
      http,
      settings,
      storage,
      customSources,
      resolveCredential: (ref) => credentials.resolve(ref),
      pdfText,
    });

  const affiliation =
    options.overrides?.affiliation ??
    createAffiliationService({
      http,
      settings,
      customSources,
      resolveCredential: (ref) => credentials.resolve(ref),
      pdfText,
    });

  const fulltext =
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

  const citations =
    options.overrides?.citations ??
    createCitationsService({
      settings,
      http,
      credentials: { resolve: (ref: string) => credentials.resolve(ref) },
      rateLimiter: createRateLimiter({ minIntervalMs: 1100, blockDurationMs: 60_000 }),
    });

  const metrics =
    options.overrides?.metrics ??
    createMetricsService({
      providers: [...customSources.list('partition'), ...customSources.list('if')].map((source) =>
        createCustomMetricsProvider({ source, client: http }),
      ),
      top: createLiveTopResolver(prefs),
      aggregatorId: 'metrics',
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

  const keywords =
    options.overrides?.keywords ??
    createKeywordsService({
      ai,
      storage,
      aliases: { entries: readAliasEntries(prefs) },
      authorKeywords: async (ref) => {
        const record = await reader.getItem(ref);
        if (!record) return null;
        return { extra: record.fields.extra ?? null, tags: record.tags };
      },
    });

  const defaultLibraryId = zotero.Libraries?.userLibraryID ?? 1;
  const recommendations =
    options.overrides?.recommendations ??
    createRecommendationsService({
      citations,
      keywords,
      metrics,
      storage,
      collections: buildCollectionItemSource(storage, reader.findByIdentifiers, defaultLibraryId),
      state: buildStatePort(prefs),
      weights: readWeights(prefs),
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
    keywords,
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
  const journalCatalog = createJournalCatalog({ backend });
  /** 内置 Top 名单（随插件打包，读一次缓存）。 */
  const builtinTopLists = loadBuiltinTopLists(zotero.File ?? {});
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
    services,
    preferenceStore: preferences,
    // 键名必须与面板脚本读取的一致（settings-pane.ts 读 app.listModels）。
    listModels: listAiModels,
    aiCredential,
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

  const createJobContext = createJobContextFactory({ logger, events, now });
  const queue = createJobQueue({ logger: logger.child('queue'), events, now });

  const itemColumns = createItemTreeColumns({
    zotero,
    services,
    logger: logger.child('item-columns'),
    pluginID: options.pluginID ?? 'paper-enricher@local.research',
    createContext: (jobId: string) => createJobContext(jobId, new AbortController().signal),
  });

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
        pluginVersion: options.pluginVersion ?? '0.3.30',
        contractsVersion: CONTRACTS_VERSION,
        now,
        socketFactory: options.agent?.socketFactory,
        discoveryWriter: options.agent?.discoveryWriter,
        discoveryDirectory: options.agent?.discoveryDirectory,
        instanceId: options.agent?.instanceId,
        promptService: options.agent?.promptService,
      });

  const ui = createUiBridge({
    zotero,
    services,
    preferences,
    logger: logger.child('ui'),
    pdfText,
    createContext: (jobId: string) => createJobContext(jobId, new AbortController().signal),
    extraTools: () => agentIntegration?.menuItems ?? [],
    extraWindowArgs: () =>
      ({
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
        // 「Top 期刊名单」窗口用它一键并入内置名单。
        topLists: builtinTopLists,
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
    container,
    registry,
    events,
    queue,
    logger,
    services,
    ui,
    itemColumns,
    agent: agentIntegration,
    pdfText,
    createJobContext: (jobId, signal) => createJobContext(jobId, signal),
    async start() {
      if (started) return;
      await Promise.resolve(zotero.initializationPromise);
      await registry.startAll({ services: container, logger });
      itemColumns.register();
      // 启动时已经打开的主窗口不会收到 onMainWindowLoad，这里补挂。
      for (const window of zotero.getMainWindows?.() ?? []) bindColumnPicker(window);
      started = true;
    },
    async stop() {
      // 先取消在跑的任务，再注销界面，最后逆序停止模块。
      queue.cancelAll('插件正在停用');
      for (const dispose of columnPickerBindings.values()) dispose();
      columnPickerBindings.clear();
      itemColumns.unregister();
      ui.unregisterAllWindows();
      await registry.stopAll({ services: container, logger });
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
