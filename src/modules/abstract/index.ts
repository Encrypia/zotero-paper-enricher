/**
 * 03-abstract 模块对外入口。
 *
 * 只依赖 src/contracts 与 src/core：网络走注入的 HttpClient，PDF 文本与 Zotero DOI 翻译器
 * 由 12 适配后注入，模块自身不访问 Zotero、不读写真实文库。
 */

export { createAbstractService, type AbstractServiceOptions, type FindAbstractOptions } from './service.js';
export {
  createAffiliationService,
  countriesOf,
  type AffiliationServiceOptions,
  type FindAffiliationOptions,
} from './affiliation/service.js';
export { createAbstractModule, type AbstractModuleDeps } from './module.js';

export {
  ABSTRACT_MODULE_ID,
  PROVIDER_IDS,
  defaultAbstractProviders,
  defaultAffiliationProviders,
  resolveFieldProviders,
  type BuiltinProviderId,
  type ResolvedFieldProviders,
} from './settings.js';

export {
  cleanMarkup,
  collapseWhitespace,
  doisMatch,
  extractPdfAbstract,
  normalizeDoi,
  type PdfAbstractExtraction,
} from './text.js';

export {
  createProviderSkipList,
  invalidResponseError,
  ProviderIdentityMismatchError,
  ProviderRequestError,
  requestJson,
  requestText,
  unsupportedError,
  type ProviderSkipList,
  type RetryPolicy,
} from './http.js';

export {
  createMemoryAffiliationStore,
  type AbstractReader,
  type AffiliationStore,
  type CredentialResolver,
  type CustomSourceRegistry,
  type DoiTranslationCandidate,
  type DoiTranslator,
  type PdfTextSource,
  type RetryOptions,
} from './deps.js';

export { findBuiltinProvider, listBuiltinProviderIds, type AbstractProvider } from './providers/index.js';
export type { ProviderTextOutcome } from './providers/types.js';
export type { AbstractProviderArgs } from './providers/types.js';
export { parseHtmlMeta, looksLikeChallengePage } from './providers/publisher.js';
export { parsePubmedXml, pubmedAbstractText, type PubmedRecord } from './providers/pubmed-xml.js';
export { reconstructOpenAlexAbstract } from './providers/openalex.js';
export {
  PDF_BOUNDARY_AMBIGUOUS_NOTE,
  PDF_OCR_REQUIRED_NOTE,
  localPdfProvider,
} from './providers/local-pdf.js';
export {
  createCustomAbstractProvider,
  buildCustomSourceUrl,
  resolveHeaders,
} from './providers/custom-http.js';

export { detectCountry, englishCountryName, COUNTRY_CODE_LIST, type DetectedCountry } from './country.js';
export {
  institutionsFromPdfFirstPage,
  parseAffiliation,
  type ParsedInstitution,
} from './affiliation/parse.js';
export {
  createCustomAffiliationProvider,
  findAffiliationProvider,
  crossrefAffiliationRecords,
  openAlexAffiliationRecords,
  pubmedAffiliationRecords,
  type AffiliationProvider,
  type AffiliationProviderOutcome,
} from './affiliation/providers.js';
