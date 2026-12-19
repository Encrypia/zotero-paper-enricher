import type { WorkIdentity } from '../contracts/identity.js';
import {
  createFieldSettings,
  enabledProviders,
  type FieldId,
  type FieldSettings,
  type ModuleSettings,
  type ProviderSetting,
  type SettingsStore,
} from '../contracts/settings.js';

/**
 * 条目路线：一条文献该走海外库，还是中文/本地通道。
 *
 * 中文期刊与国内学位论文在 Crossref/OpenAlex/PubMed/JCR 这些海外库里基本没有记录，
 * 按海外路线去查只会白花请求，还可能把不相关的英文题名当成同一篇文献。
 * 判定只用条目自身字段，不读库、不发请求。
 */
export type ItemRoute = 'international' | 'chinese-journal' | 'thesis';

export interface RouteInput {
  itemType?: string | null;
  /** Zotero 的 language 字段；中文条目通常是 `zh-CN`。 */
  language?: string | null;
  title?: string | null;
  journalTitle?: string | null;
  doi?: string | null;
}

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/gu;

/** 中文题名/刊名的判定阈值：中日韩字符占非空白字符的比例。 */
export const CJK_ROUTE_THRESHOLD = 0.3;

export function cjkRatio(text: string | null | undefined): number {
  const value = (text ?? '').replace(/\s+/g, '');
  if (!value) return 0;
  return (value.match(CJK)?.length ?? 0) / value.length;
}

export function isChineseLanguage(language: string | null | undefined): boolean {
  const value = (language ?? '').trim().toLowerCase();
  if (!value) return false;
  return value === 'zh' || value.startsWith('zh-') || value === 'zh_cn' || value === 'chinese' || value === '中文';
}

/**
 * 是否属于「海外库不覆盖」的条目。
 *
 * 优先看 language、itemType 与刊名；仅语言、刊名和 DOI 都缺失时，以中文题名兜底。
 * 已知英文刊名的中文译名不会因此误判成中文期刊。
 */
export function resolveItemRoute(input: RouteInput): ItemRoute {
  if ((input.itemType ?? '').trim() === 'thesis') return 'thesis';
  if (isChineseLanguage(input.language)) return 'chinese-journal';
  if (cjkRatio(input.journalTitle) >= CJK_ROUTE_THRESHOLD) return 'chinese-journal';
  // 仅在语言和刊名均缺失时才用中文题名兜底，避免把已知英文期刊的中文译名误判。
  if (!input.language?.trim() && !input.journalTitle?.trim() && !input.doi?.trim() && cjkRatio(input.title) >= CJK_ROUTE_THRESHOLD) return 'chinese-journal';
  return 'international';
}

/**
 * 服务层只有身份可用时的近似判定：优先刊名，仅缺刊名和 DOI 时以中文题名兜底。
 */
export function routeFromIdentity(identity: Pick<WorkIdentity, 'title' | 'journal'> & Partial<Pick<WorkIdentity, 'doi'>> | null | undefined): ItemRoute {
  if (!identity) return 'international';
  if (cjkRatio(identity.journal?.title) >= CJK_ROUTE_THRESHOLD) return 'chinese-journal';
  if (!identity.journal?.title?.trim() && !identity.doi?.trim() && cjkRatio(identity.title) >= CJK_ROUTE_THRESHOLD) return 'chinese-journal';
  return 'international';
}

export function routeNeedsOverseasSources(route: ItemRoute): boolean {
  return route === 'international';
}

export type RouteStep = 'abstract' | 'affiliation' | 'fulltext' | 'metrics' | 'citations' | 'ordering';

const CHINESE_NOTE: Record<RouteStep, string> = {
  abstract: '中文来源：Crossref/OpenAlex/PubMed 等海外库不覆盖，只能从本地 PDF 或自定义来源取摘要',
  affiliation: '中文来源：署名与机构只从 PDF 首页或自定义来源解析，不查海外库',
  fulltext: '中文来源：不查询 doi.org/arXiv；请用条目已有的本地 PDF，或用「机构权限检索」打开中文库',
  metrics: '中文来源：JCR 分区与影响因子只覆盖英文期刊，中文期刊没有对应指标',
  citations: '中文来源：Crossref/OpenAlex/Semantic Scholar 不收录中文期刊引文',
  ordering: '中文来源：文献排序需要 PDF 参考文献解析，该能力尚未启用',
};

const THESIS_NOTE: Record<RouteStep, string> = {
  abstract: '学位论文：摘要只从本地 PDF 抽取，不查海外库',
  affiliation: '学位论文：机构取「学位授予单位」，不查海外库',
  fulltext: '学位论文：只用本地 PDF；缺少 PDF 时请先添加或用「机构权限检索」打开学位论文库',
  metrics: '学位论文：不属于期刊，没有分区/影响因子',
  citations: '学位论文：暂不抓取引文与被引',
  ordering: '学位论文：暂不参与文献排序',
};

/** 列内说明文案；国际路线返回 null，表示不需要额外解释。 */
export function routeNote(route: ItemRoute, step: RouteStep): string | null {
  if (route === 'international') return null;
  return route === 'thesis' ? THESIS_NOTE[step] : CHINESE_NOTE[step];
}

export function routeLabel(route: ItemRoute): string | null {
  return route === 'chinese-journal' ? '中文期刊' : route === 'thesis' ? '学位论文' : null;
}

/** 插件可处理的条目类型：英文期刊论文，以及国内学位论文（走本地 PDF/中文库通道）。 */
export const SUPPORTED_ITEM_TYPES: readonly string[] = ['journalArticle', 'thesis'];

export function isSupportedItemType(itemType: string | null | undefined): boolean {
  return SUPPORTED_ITEM_TYPES.includes((itemType ?? '').trim());
}

/** 不支持条目类型时给用户看的说明。 */
export const UNSUPPORTED_ITEM_MESSAGE = '不支持该条目类型（只处理期刊论文与学位论文）';

/** 扫描窗口标题下方的一句话说明。 */
export function routeHintText(route: ItemRoute): string | null {
  if (route === 'chinese-journal') return '中文期刊：不查海外库；摘要与全文用本地 PDF 或「机构权限检索」，无 JCR 分区/影响因子';
  if (route === 'thesis') return '学位论文：摘要与全文用本地 PDF；不查分区/影响因子与引文';
  return null;
}

/** 中文通道要停掉的海外内置来源（自定义来源不受影响）。 */
export const OVERSEAS_PROVIDERS: Readonly<Record<string, readonly string[]>> = {
  abstract: ['crossref', 'openalex', 'europepmc', 'semantic_scholar', 'datacite', 'pubmed', 'publisher_page'],
  affiliation: ['openalex', 'pubmed', 'crossref'],
};

const FIELD_OF_MODULE: Readonly<Record<string, FieldId>> = { abstract: 'abstract', affiliation: 'affiliation' };

function fieldOf(settings: ModuleSettings | null, field: FieldId): FieldSettings | null {
  return settings?.fields?.find((entry) => entry.field === field) ?? null;
}

/**
 * 中文通道的设置视图：把该字段里的海外内置来源标记为停用，其余（自定义来源、本地 PDF、
 * Zotero 翻译器、用户顺序与整体开关）原样保留。用户主动关掉整个字段时也照旧尊敬。
 */
export function createChinaRouteSettings(
  base: SettingsStore,
  defaults: { abstract?: () => ProviderSetting[]; affiliation?: () => ProviderSetting[] } = {},
): SettingsStore {
  return {
    readModule: async (moduleId: string) => {
      const value = await base.readModule(moduleId);
      const field = FIELD_OF_MODULE[moduleId];
      const disabled = OVERSEAS_PROVIDERS[moduleId];
      if (!field || !disabled?.length) return value;
      const saved = fieldOf(value, field);
      if (saved && !saved.enabled) return value;
      const fallback = (moduleId === 'abstract' ? defaults.abstract : defaults.affiliation)?.() ?? [];
      const providers = (saved ? enabledProviders(saved) : fallback).map((provider) =>
        disabled.includes(provider.id) ? { ...provider, enabled: false } : provider,
      );
      const fields = [
        ...(value?.fields ?? []).filter((entry) => entry.field !== field),
        createFieldSettings({ field, enabled: true, providers, template: saved?.template ?? null }),
      ];
      return {
        moduleId: value?.moduleId ?? moduleId,
        updatedAt: value?.updatedAt ?? '',
        fields,
      } satisfies ModuleSettings;
    },
    writeModule: (settings) => base.writeModule(settings),
    listModules: () => base.listModules(),
    resetModule: (moduleId) => base.resetModule(moduleId),
  };
}
