import {
  createProviderSetting,
  enabledProviders,
  normalizeProviderOrder,
  type FieldId,
  type ModuleSettings,
  type ProviderSetting,
  type SettingsStore,
} from '../../contracts/settings.js';

/** 本模块在 SettingsStore 中的模块 id。 */
export const ABSTRACT_MODULE_ID = 'abstract';

/** 稳定来源 id；attempts、provenance 与设置里的 id 必须一致。 */
export const PROVIDER_IDS = {
  crossref: 'crossref',
  openalex: 'openalex',
  europePmc: 'europepmc',
  semanticScholar: 'semantic_scholar',
  datacite: 'datacite',
  pubmed: 'pubmed',
  publisherPage: 'publisher_page',
  zoteroTranslator: 'zotero_translator',
  localPdf: 'local_pdf',
} as const;

export type BuiltinProviderId = (typeof PROVIDER_IDS)[keyof typeof PROVIDER_IDS];

const ABSTRACT_PROVIDERS: ReadonlyArray<{ id: BuiltinProviderId; label: string }> = [
  { id: PROVIDER_IDS.crossref, label: 'Crossref' },
  { id: PROVIDER_IDS.openalex, label: 'OpenAlex' },
  { id: PROVIDER_IDS.europePmc, label: 'Europe PMC' },
  { id: PROVIDER_IDS.semanticScholar, label: 'Semantic Scholar' },
  { id: PROVIDER_IDS.datacite, label: 'DataCite' },
  { id: PROVIDER_IDS.pubmed, label: 'PubMed' },
  { id: PROVIDER_IDS.publisherPage, label: '出版社页面' },
  { id: PROVIDER_IDS.zoteroTranslator, label: 'Zotero DOI 元数据' },
  { id: PROVIDER_IDS.localPdf, label: '本地 PDF 前三页' },
];

const AFFILIATION_PROVIDERS: ReadonlyArray<{ id: BuiltinProviderId; label: string }> = [
  { id: PROVIDER_IDS.openalex, label: 'OpenAlex' },
  { id: PROVIDER_IDS.pubmed, label: 'PubMed' },
  { id: PROVIDER_IDS.crossref, label: 'Crossref' },
  { id: PROVIDER_IDS.localPdf, label: 'PDF 首页' },
];

/** 默认顺序沿用 0.1.6；每次返回新对象，避免调用方改动共享状态。 */
export function defaultAbstractProviders(): ProviderSetting[] {
  return normalizeProviderOrder(
    ABSTRACT_PROVIDERS.map((provider, index) =>
      createProviderSetting({ id: provider.id, label: provider.label, order: index }),
    ),
  );
}

/** 机构抓取默认顺序：OpenAlex → PubMed → Crossref → PDF 首页。 */
export function defaultAffiliationProviders(): ProviderSetting[] {
  return normalizeProviderOrder(
    AFFILIATION_PROVIDERS.map((provider, index) =>
      createProviderSetting({ id: provider.id, label: provider.label, order: index }),
    ),
  );
}

export interface ResolvedFieldProviders {
  /** 字段总开关；false 时调用方直接返回 not_requested。 */
  enabled: boolean;
  /** 已按 order 归一化的启用来源；可能为空（用户全关）。 */
  providers: ProviderSetting[];
  /** 使用默认值时说明原因，便于日志排查。 */
  source: 'settings' | 'default' | 'settings_error';
}

function findField(settings: ModuleSettings | null, field: FieldId): ModuleSettings['fields'][number] | null {
  if (!settings) return null;
  return settings.fields.find((entry) => entry.field === field) ?? null;
}

/**
 * 读取字段的来源开关与顺序。
 *
 * 只有「没有任何已保存记录」时才回退默认值；用户保存过的列表（哪怕全部停用）尊重用户选择。
 * 设置读取失败时回退默认值并标记 settings_error，不阻断抓取。
 */
export async function resolveFieldProviders(
  store: SettingsStore | null,
  field: FieldId,
  defaults: () => ProviderSetting[],
  moduleId = ABSTRACT_MODULE_ID,
): Promise<ResolvedFieldProviders> {
  if (!store) return { enabled: true, providers: defaults(), source: 'default' };
  let settings: ModuleSettings | null;
  try {
    settings = await store.readModule(moduleId);
  } catch {
    return { enabled: true, providers: defaults(), source: 'settings_error' };
  }
  const fieldSettings = findField(settings, field);
  if (!fieldSettings) return { enabled: true, providers: defaults(), source: 'default' };
  if (!fieldSettings.enabled) return { enabled: false, providers: [], source: 'settings' };
  if (!fieldSettings.providers.length) return { enabled: true, providers: defaults(), source: 'default' };
  return { enabled: true, providers: enabledProviders(fieldSettings), source: 'settings' };
}
