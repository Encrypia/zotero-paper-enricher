import type { SettingsStore } from '../../contracts/settings.js';
import { enabledProviders } from '../../contracts/settings.js';

export const CITATIONS_MODULE_ID = 'citations';

/** 默认顺序：OpenAlex → Semantic Scholar → Crossref（Crossref 只作参考文献补充）。 */
export const DEFAULT_CITATION_PROVIDER_IDS = ['openalex', 'semantic_scholar', 'crossref'] as const;

export const DEFAULT_CITATION_PROVIDER_LABELS: Record<string, string> = {
  openalex: 'OpenAlex',
  semantic_scholar: 'Semantic Scholar',
  crossref: 'Crossref',
};

export interface CitationProviderSelection {
  id: string;
  label: string;
  order: number;
  /** 指向安全存储的引用；明文密钥不经过设置。 */
  credentialRef: string | null;
}

export interface CitationSettings {
  /** 引用/被引字段整体开关。 */
  enabled: boolean;
  /** 已启用来源，按用户顺序排列。 */
  providers: CitationProviderSelection[];
}

export function defaultCitationSettings(): CitationSettings {
  return {
    enabled: true,
    providers: DEFAULT_CITATION_PROVIDER_IDS.map((id, index) => ({
      id,
      label: DEFAULT_CITATION_PROVIDER_LABELS[id] ?? id,
      order: index,
      credentialRef: null,
    })),
  };
}

/**
 * 读取 settings 服务的 citations 字段。
 * 未保存过设置时回落到默认顺序；模块缺失或字段关闭都明确返回 enabled=false。
 */
export async function readCitationSettings(store: SettingsStore | null): Promise<CitationSettings> {
  if (!store) return defaultCitationSettings();
  let moduleSettings;
  try {
    moduleSettings = await store.readModule(CITATIONS_MODULE_ID);
  } catch {
    return defaultCitationSettings();
  }
  if (!moduleSettings) return defaultCitationSettings();
  const field = moduleSettings.fields.find((entry) => entry.field === 'citations');
  if (!field) return defaultCitationSettings();
  if (!field.enabled) return { enabled: false, providers: [] };
  const providers = enabledProviders(field).map((provider, index) => ({
    id: provider.id,
    label: provider.label,
    order: index,
    credentialRef: provider.credentialRef,
  }));
  return { enabled: true, providers };
}
