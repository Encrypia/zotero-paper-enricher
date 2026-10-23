/**
 * 全文模块对外入口。
 *
 * 契约版本：v1.1.0（src/contracts 只读）。本模块只导出 FulltextService 实现、
 * 适配器接口与 Fake，不导入其他业务模块。
 */
export { createFulltextService, isUsableFulltext, FULLTEXT_DEFAULTS, FULLTEXT_MODULE_ID, DEFAULT_RESOLVER_METHODS } from './service.js';
export type { FulltextServiceConfig, FulltextServiceDeps, FulltextServiceHandle } from './service.js';

export type {
  FulltextGateway,
  GatewayResolveHooks,
  LocalAttachmentRecord,
  PdfTextLayer,
  ResolverMethod,
} from './gateway.js';

export type { FileFetchRequest, FileFetchResponse, FileFetcher } from './fetcher.js';
export { createHttpClientFileFetcher, headerValue } from './fetcher.js';
export type { HttpClientFileFetcherOptions } from './fetcher.js';

export {
  hasPdfMagic,
  isPdfContentType,
  looksLikeHtml,
  normalizeContentType,
  validateFileResponse,
} from './pdf-validation.js';
export type { FileValidation, FileValidationCode, FileValidationInput } from './pdf-validation.js';

export { inspectLocalAttachments } from './local-attachments.js';
export type { LocalAttachmentInspection, LocalAttachmentState } from './local-attachments.js';

export { detectSectionTitle, fragmentText, normalizeExtractedText } from './text-location.js';
export type { FragmentOptions, FragmentedText } from './text-location.js';

export { BUILTIN_FULLTEXT_PROVIDER_IDS, builtinProbeTargets, planProbeTargets } from './providers.js';
export type {
  BuiltinFulltextProviderId,
  CustomProbeTarget,
  ProbeTarget,
  ProviderPlan,
  ProviderPlanInput,
  UrlProbeTarget,
} from './providers.js';

export { errorFromUnknown, FulltextFetchError, moduleProviderError } from './errors.js';
export type { FetchFailureReason } from './errors.js';

export {
  attachmentRecord,
  binaryFixtureBytes,
  bytesFromText,
  createFakeFileFetcher,
  createFakeFulltextGateway,
  createFakeHttpClient,
  FAKE_PDF_TEXT,
  htmlFixtureBytes,
  pdfFixtureBytes,
} from './fakes.js';
export type {
  FakeFileFetcher,
  FakeFileResponseSpec,
  FakeFulltextGateway,
  FakeFulltextGatewayOptions,
  FakeGatewayCall,
  FakeHttpClient,
  FakeHttpRoute,
  FakeIdentityInput,
} from './fakes.js';
