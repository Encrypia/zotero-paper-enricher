import type { AbstractResult, KeywordResult } from './abstract.js';
import type { AffiliationResult, WorkAffiliation } from './affiliation.js';
import type { AiConnectionTest, AiMaterialPreview, AiProviderConfig, AiStructuredRequest, AiStructuredResult } from './ai.js';
import type { CitationBudget, CitationResult, CitationStatistics } from './citations.js';
import type { CitationDirection } from './citations.js';
import type { FulltextResult, LocatedTextResult, TextExtractionRequest } from './fulltext.js';
import type { CollectionRef, ItemRef, JournalIdentity, WorkIdentity } from './identity.js';
import type { JobContext } from './jobs.js';
import type { KeywordIndexResult, KeywordQuery, KeywordSearchResult, KeywordTerm } from './keywords.js';
import type { PaperMaterial } from './material.js';
import type { JournalMetricResult } from './metrics.js';
import type { MetricSystem } from './metrics.js';
import type { AiNoteResult } from './notes.js';
import type { ProviderResult } from './results.js';
import type { RecommendationRequest, RecommendationResult } from './recommendations.js';
import type { SettingsStore } from './settings.js';
import type { StorageService } from './storage.js';

/**
 * 各业务模块对外服务接口。业务模块只依赖这些接口与 src/contracts 的类型，
 * 不得导入其他模块的内部实现。
 */
export interface IdentityService {
  resolve(ref: ItemRef, ctx: JobContext): Promise<ProviderResult<WorkIdentity>>;
  resolveJournal(ref: ItemRef, ctx: JobContext): Promise<ProviderResult<JournalIdentity>>;
}

export interface AbstractService {
  findAbstract(identity: WorkIdentity, ctx: JobContext): Promise<AbstractResult>;
  /** 作者关键词（OpenAlex / Europe PMC）；与摘要查询互不影响。 */
  findKeywords?(identity: WorkIdentity, ctx: JobContext): Promise<KeywordResult>;
}

/**
 * 机构与国家抓取（并入 03 的原文元数据能力）。
 * 默认来源顺序：OpenAlex → PubMed → Crossref → PDF 首页；用户可在设置里调整。
 */
export interface AffiliationService {
  findAffiliation(identity: WorkIdentity, ctx: JobContext): Promise<AffiliationResult>;
  /** 用户手动修改机构/国家；manualEdited=true 后重新抓取不得静默覆盖。 */
  saveManualAffiliation(item: ItemRef, affiliation: WorkAffiliation, ctx: JobContext): Promise<AffiliationResult>;
}

export interface FulltextService {
  findFulltext(identity: WorkIdentity, ctx: JobContext): Promise<FulltextResult>;
  extractText(request: TextExtractionRequest, ctx: JobContext): Promise<LocatedTextResult>;
}

export interface CitationsService {
  fetchEdges(
    identity: WorkIdentity,
    direction: CitationDirection,
    budget: CitationBudget,
    ctx: JobContext,
    /**
     * `cacheOnly`：只读本地已保存的引文图，缺缓存时返回 not_requested，不发网络请求。
     * 推荐窗口用它做「本地初筛」，避免为候选池里的每篇文献都抓一遍引文。
     */
    options?: { cacheOnly?: boolean },
  ): Promise<CitationResult>;
  statistics(identity: WorkIdentity, ctx: JobContext): Promise<ProviderResult<CitationStatistics>>;
  /** 一跳候选，供 recommendations 使用；不自动把节点加入文库。 */
  oneHopCandidates(
    identity: WorkIdentity,
    budget: CitationBudget,
    ctx: JobContext,
  ): Promise<ProviderResult<WorkIdentity[]>>;
}

export interface MetricsService {
  lookupJournal(
    journal: JournalIdentity,
    years: number[],
    ctx: JobContext,
    options?: { systems?: readonly MetricSystem[]; forceRefresh?: boolean },
  ): Promise<JournalMetricResult>;
}

export interface AiService {
  testConnection(config: unknown, ctx: JobContext): Promise<AiConnectionTest>;
  previewMaterials(request: AiStructuredRequest, ctx: JobContext): Promise<AiMaterialPreview>;
  /** 唯一发起真实 AI 请求的入口。 */
  generateStructured<T>(request: AiStructuredRequest, ctx: JobContext): Promise<AiStructuredResult<T>>;
  /** v1.1.2 可选：只读当前配置（不含密钥），供界面显示模型与上下文上限。 */
  readConfig?(): Readonly<AiProviderConfig> | null;
}

export interface NotesService {
  /**
   * v1.1.2：options 允许调用方显式选择材料与确认。
   * 未提供 options 时默认只用摘要，且必须走预览确认。
   */
  buildNote(material: PaperMaterial, ctx: JobContext, options?: NoteBuildOptions): Promise<AiNoteResult>;
}

export interface NoteBuildOptions {
  /** 显式允许使用全文；默认 false，只用摘要。 */
  useFulltext?: boolean;
  /** 预览签发的 id；缺省时实现必须自行预览并要求确认。 */
  previewId?: string | null;
  /** 强制重新生成（忽略已有简记）。 */
  force?: boolean;
}

export interface KeywordsService {
  buildIndex(material: PaperMaterial, ctx: JobContext): Promise<KeywordIndexResult>;
  search(query: KeywordQuery, collection: CollectionRef | null, ctx: JobContext): Promise<KeywordSearchResult>;
  /**
   * v1.1.3 可选：把任意文本（例如外部候选的题名+摘要）匹配到已有词库术语。
   * 供 10 做关键词相关度，不需要候选已入库。
   */
  matchTerms?(text: string, ctx: JobContext): Promise<ProviderResult<KeywordTerm[]>>;
}

export interface RecommendationsService {
  recommend(request: RecommendationRequest, ctx: JobContext): Promise<RecommendationResult>;
}

/** 服务注册表：模块通过它获取依赖，而不是导入其他模块的实现文件。 */
export interface ServiceMap {
  identity: IdentityService;
  storage: StorageService;
  settings: SettingsStore;
  abstract: AbstractService;
  affiliation: AffiliationService;
  fulltext: FulltextService;
  citations: CitationsService;
  metrics: MetricsService;
  ai: AiService;
  notes: NotesService;
  keywords: KeywordsService;
  recommendations: RecommendationsService;
}

export type ServiceName = keyof ServiceMap;

/** 只读视图，供模块按名取服务。 */
export interface ServiceContainer {
  get<K extends ServiceName>(name: K): ServiceMap[K];
  has(name: ServiceName): boolean;
}

export const SERVICE_NAMES: readonly ServiceName[] = [
  'identity',
  'storage',
  'settings',
  'abstract',
  'affiliation',
  'fulltext',
  'citations',
  'metrics',
  'ai',
  'notes',
  'keywords',
  'recommendations',
];
