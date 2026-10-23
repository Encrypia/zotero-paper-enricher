export {
  buildMetricDisplayFields,
  comparableMetrics,
  resolveTopState,
  type MetricDisplayFields,
  type MetricDisplayOptions,
} from './display.js';
export {
  detectFieldConflicts,
  planMetricsMigration,
  METRICS_FORBIDDEN_ITEM_FIELDS,
  type FieldConflict,
  type FieldConflictReport,
  type ForbiddenItemField,
  type ItemFieldSnapshot,
  type MetricsMigrationInput,
  type MetricsMigrationPlan,
} from './conflicts.js';
export {
  formatIssnLoose,
  journalIdentityKey,
  matchJournal,
  normalizeJournalTitle,
  MATCH_CONFIDENCE,
  type JournalMatch,
  type JournalMatchRecord,
  type MatchOutcome,
} from './match.js';
export { createMetricsModule, METRICS_MODULE_ID, type MetricsModuleOptions } from './module.js';
export { createCustomMetricsProvider, type CustomMetricsProviderOptions } from './providers/custom-http.js';
export { createEasyScholarProvider, EASY_SCHOLAR_PROVIDER_ID, EASY_SCHOLAR_UNVERIFIED_NOTE, type EasyScholarProviderOptions } from './providers/easyscholar.js';
export { createLocalTableProvider, type LocalTableProviderOptions } from './providers/local-table.js';
export { createMetricsService, type MetricsServiceOptions } from './service.js';
export {
  buildMetricRow,
  createTableSnapshotMetadata,
  defaultMetricName,
  hashTableContent,
  metricDimensionKey,
  normalizeHeader,
  normalizeIssn,
  normalizeMetricSystem,
  normalizeQuartile,
  parseMetricsTable,
  rowsFromJsonPayload,
  validateTableSnapshotMetadata,
  TABLE_SNAPSHOT_KEYS,
  type ImportIssue,
  type MetricRow,
  type MetricsTable,
  type RowInput,
  type TableFormat,
  type TableSnapshotMetadata,
} from './table.js';
export {
  BUILTIN_TOP_LIST_LABEL,
  builtInTopExample,
  createTopListEntry,
  createTopResolver,
  MAX_USER_TOP_ENTRIES,
  validateTopListEntries,
  type BuiltInTopList,
  type TopListEntry,
  type TopResolution,
  type TopResolver,
  type TopResolverConfig,
} from './top.js';
export type {
  MetricDraft,
  MetricsLookupRequest,
  MetricsProvider,
  ProviderAvailability,
  ProviderLookupOutcome,
  ProviderOutcomeStatus,
} from './types.js';
