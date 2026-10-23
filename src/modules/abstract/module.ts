import type { HttpClient } from '../../contracts/http.js';
import type { AbstractService, AffiliationService } from '../../contracts/services.js';
import type { SettingsStore } from '../../contracts/settings.js';
import type { MutableServiceContainer } from '../../core/container.js';
import type { ModuleDefinition } from '../../core/module.js';
import type {
  AbstractReader,
  AffiliationStore,
  CredentialResolver,
  CustomSourceRegistry,
  DoiTranslator,
  PdfTextSource,
  RetryOptions,
} from './deps.js';
import { createAffiliationService } from './affiliation/service.js';
import { createProviderSkipList } from './http.js';
import { createAbstractService } from './service.js';
import { ABSTRACT_MODULE_ID } from './settings.js';

export interface AbstractModuleDeps {
  http: HttpClient;
  settings?: SettingsStore | null;
  storage?: AbstractReader | null;
  customSources?: CustomSourceRegistry | null;
  resolveCredential?: CredentialResolver | null;
  pdfText?: PdfTextSource | null;
  doiTranslator?: DoiTranslator | null;
  affiliationStore?: AffiliationStore;
  retry?: RetryOptions;
  /** 12 传入可写容器时，模块启动即注册 abstract 与 affiliation 两个服务。 */
  container?: MutableServiceContainer;
}

/**
 * 03 模块定义：同时提供 abstract 与 affiliation 两个服务。
 *
 * requires 只声明 settings（来源开关与顺序的唯一来源）。storage、pdfText、doiTranslator
 * 都是可选注入：未接入时对应来源会记录 not_requested，而不是让整个模块启动失败。
 */
export function createAbstractModule(deps: AbstractModuleDeps): ModuleDefinition {
  const skipList = createProviderSkipList();
  const abstractService: AbstractService = createAbstractService({
    http: deps.http,
    settings: deps.settings ?? null,
    storage: deps.storage ?? null,
    customSources: deps.customSources ?? null,
    resolveCredential: deps.resolveCredential ?? null,
    pdfText: deps.pdfText ?? null,
    doiTranslator: deps.doiTranslator ?? null,
    skipList,
    retry: deps.retry,
  });
  const affiliationService: AffiliationService = createAffiliationService({
    http: deps.http,
    settings: deps.settings ?? null,
    store: deps.affiliationStore,
    pdfText: deps.pdfText ?? null,
    customSources: deps.customSources ?? null,
    resolveCredential: deps.resolveCredential ?? null,
    skipList,
    retry: deps.retry,
  });

  return {
    id: ABSTRACT_MODULE_ID,
    requires: ['settings'],
    provides: ['abstract', 'affiliation'],
    start() {
      const container = deps.container;
      if (!container) return;
      if (!container.has('abstract')) container.register('abstract', abstractService);
      if (!container.has('affiliation')) container.register('affiliation', affiliationService);
    },
    stop() {
      skipList.clear();
    },
  };
}
