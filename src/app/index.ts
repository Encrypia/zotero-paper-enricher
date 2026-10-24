/**
 * 12-integration 对外入口。
 *
 * 只导出组装与接线能力：服务实现来自 `src/modules/*`，契约与 core 只读；
 * 浏览器/窗口脚本分别从 `src/app/entry.ts` 与 `src/app/windows/*.ts` 打包。
 */
export {
  createPaperEnricherApp,
  type CompositionOptions,
  type PaperEnricherApp,
} from './composition.js';
export {
  app,
  createPaperEnricherApp as createApp,
  onMainWindowLoad,
  onMainWindowUnload,
  shutdown,
  startup,
  type AddonInfo,
  type StartupReport,
} from './entry.js';
export {
  assertRuntimeCapabilities,
  isSupportedZoteroVersion,
  type RuntimeItem,
  type RuntimeCollection,
  type RuntimeMainWindow,
  type RuntimePrefs,
  type RuntimeScope,
  type RuntimeServices,
  type RuntimeZotero,
  type RuntimeXulDocument,
  type RuntimeXulElement,
} from './runtime.js';
export { createAppLogger, createZoteroLogSink } from './logger.js';
export { createJobContextFactory } from './job-context.js';
export { createUiBridge, type MenuScope, type UiBridge, type UiBridgeOptions } from './ui.js';
export { collectLocalMaterials, titlesOf, toAiWindowItems, type LocalMaterialResult } from './material.js';
export { createZoteroHttpClient, type ZoteroHttpClientOptions } from './adapters/http-client.js';
export { createZoteroFileFetcher } from './adapters/file-fetcher.js';
export { createZoteroLibraryGateway, createCollectionQuery } from './adapters/zotero-library.js';
export { createZoteroFileBackend, type FileBackendOptions } from './adapters/file-backend.js';
export { createZoteroFulltextGateway, createPdfTextSource } from './adapters/fulltext-gateway.js';
export { createZoteroPrefAccess, createMemoryPrefAccess, PREF_ROOT, type PrefAccess } from './adapters/prefs.js';
export { createPrefsSettingsStore, createPrefsCustomSourceRegistry } from './adapters/settings-store.js';
export { createPrefsUiPreferenceStore, UI_PREFERENCES_KEY } from './adapters/ui-prefs.js';
export {
  createBackendMetricsStore,
  createPrefsRecommendationStateStore,
  withStorageStores,
} from './adapters/optional-stores.js';
export { createAiCredentialProvider, createCredentialStore, type CredentialStore } from './adapters/credentials.js';
export {
  AGENT_SETTINGS_KEY,
  AGENT_INSTANCE_KEY,
  DEFAULT_AGENT_SETTINGS,
  createAgentIntegration,
  readAgentSettings,
  writeAgentSettings,
  type AgentIntegration,
  type AgentIntegrationOptions,
  type AgentSettings,
} from './agent/integration.js';
export { createAgentEndpoint, parseHttpRequest, parseHttpResponse, type AgentEndpoint, type AgentEndpointStatus } from './agent/http-server.js';
export { createAgentEnrichmentPort, type AgentEnrichmentPortOptions } from './agent/enrichment.js';
export { createAgentLibraryPort, type AgentLibraryPortOptions } from './adapters/agent-library.js';
export {
  countAuditEvents,
  createAgentCredentialVault,
  createBackendAgentJobStore,
  createPrefsAgentClientStore,
  createStorageActivityStore,
  readAuditScope,
  readItemHistory,
} from './adapters/agent-store.js';
export {
  createGeckoAgentSocketFactory,
  createZoteroDiscoveryWriter,
  type AgentConnection,
  type AgentConnectionHandler,
  type AgentSocket,
  type AgentSocketFactory,
} from './adapters/agent-socket.js';
