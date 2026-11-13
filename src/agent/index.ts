/**
 * 13-agent 对外入口。
 *
 * 只实现协议、鉴权、选择快照、任务转发与审计编排；业务能力全部来自注入端口。
 * 12 在启动时用该入口创建运行时，并把本机 HTTP handler 接到真实 socket 上。
 */

export {
  AGENT_SERVICE_ID,
  AGENT_DISCOVERY_FILE,
  AGENT_DISCOVERY_NOTE,
  createDiscoveryInfo,
  discoveryFilePath,
  serializeDiscoveryInfo,
  type AgentDiscoveryInfo,
  type AgentDiscoveryInput,
  type AgentDiscoveryWriter,
} from './discovery.js';

export { createAgentRuntime, isReadOnlyTool, toolNames, type AgentRuntimeSurface, type AgentSearchPageQuery } from './surface.js';

export {
  AGENT_TOOL_DEFINITIONS,
  IMPLEMENTED_TOOL_DEFINITIONS,
  invokeAgentTool,
  isFutureToolName,
  isImplementedToolName,
  toolDefinition,
  type AgentToolDefinition,
  type AgentToolEnvelope,
  type AgentToolInvocation,
} from './tools.js';

export {
  MCP_PROTOCOL_VERSION,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  createAgentSessionStore,
  handleAgentRpc,
  jsonRpcErrorPayload,
  parseEnvelope,
  type AgentRpcOptions,
  type AgentRpcOutcome,
  type AgentRpcSession,
  type AgentSessionStore,
} from './rpc.js';

export {
  AGENT_MAX_BODY_BYTES,
  createAgentHttpHandler,
  createTokenBucket,
  type AgentHttpHandler,
  type AgentHttpHandlerOptions,
  type AgentHttpRequest,
  type AgentHttpResponse,
  type AgentHttpSecurityOptions,
  type AgentPairingDecider,
  type AgentPairingOutcome,
  type AgentPairingRequest,
  type TokenBucket,
} from './http.js';

export {
  createMemoryTransport,
  type AgentTransport,
  type MemoryTransport,
  type MemoryTransportOptions,
} from './transport.js';

export {
  CREDENTIAL_TOKEN_PREFIX,
  createAgentAuthenticator,
  formatCredentialToken,
  parseCredentialToken,
  type AgentAuthenticatorOptions,
} from './pairing.js';

export {
  createSelectionSnapshotStore,
  filterBibliographicEntries,
  type FilteredSelection,
  type SelectionSnapshotInput,
  type SelectionSnapshotStore,
  type SelectionSnapshotStoreOptions,
  type SnapshotLookup,
} from './selection.js';

export { createAuditRecorder, type AuditRecorderOptions } from './activity.js';

export {
  createAgentJobExecutor,
  jobStatusFor,
  progressFor,
  recoverInterruptedJobs,
  retryableFailedCount,
  toAgentJobView,
  type AgentJobExecutorOptions,
} from './jobs.js';

export { createAgentUiContribution } from './ui.js';

export {
  AgentAuditWriteError,
  AgentRequestError,
  agentError,
  assertAgentAllowed,
  conflict,
  invalidRequest,
  notFoundRequest,
  notReady,
  protocolMismatch,
  providerErrorToAgentError,
  requestError,
  toAgentError,
  unauthenticated,
  unauthorized,
} from './errors.js';

export {
  cursorFilterHash,
  decodeCursor,
  encodeCursor,
  isRecord,
  optionalBoolean,
  optionalString,
  parseActivityQuery,
  parseCollectionRef,
  parseEnrichmentFields,
  parseEnrichmentRequest,
  parseItemRef,
  parseItemRefs,
  parseMissingField,
  requireRecord,
  requireRequestId,
  type AgentCursor,
} from './validation.js';

export {
  DEFAULT_AGENT_LIMITS,
  NON_BIBLIOGRAPHIC_ITEM_TYPES,
  type AgentActivityStore,
  type AgentAuditEventInput,
  type AgentAuditRecorder,
  type AgentAuthenticator,
  type AgentClientStore,
  type AgentCredentialVault,
  type AgentEnrichmentAttempt,
  type AgentEnrichmentItemOutcome,
  type AgentEnrichmentItemRequest,
  type AgentEnrichmentOperation,
  type AgentEnrichmentPort,
  type AgentItemMissing,
  type AgentJobExecutor,
  type AgentJobKind,
  type AgentJobRecord,
  type AgentJobStore,
  type AgentLibraryEntry,
  type AgentLibraryPort,
  type AgentLibraryQuery,
  type AgentLimits,
  type AgentPairResult,
  type AgentRateLimitConfig,
  type AgentReadiness,
  type AgentRuntime,
  type AgentRuntimeConfig,
  type AgentSelectionResult,
  type AgentSurfaceOptions,
  type AuditOnFailure,
} from './types.js';

export { hashText, itemKeyOf, randomId, randomSecret } from './ids.js';
export { type AbstractView, type TextChunkQuery, type TextChunkView } from './material.js';
export {
  createAgentCatalogReader,
  type AgentCatalogReader,
  type AgentCatalogReaderOptions,
} from './catalog.js';
export { redactAuditDetails, redactAuditSummary } from './redact.js';
