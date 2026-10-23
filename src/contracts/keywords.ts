import type { WorkIdentity } from './identity.js';
import type { JobContext } from './jobs.js';
import type { Provenance } from './provenance.js';
import type { ProviderResult } from './results.js';

/**
 * 关键词与结构化检索。
 *
 * 约束：
 * - 作者关键词、机器抽取词与模型推断主题必须区分来源；
 * - 同义词归一不得把名字相近的不同方法合并；
 * - 写 Zotero 标签需要单独开关，并且只经由 storage 执行。
 */
export type KeywordSource = 'author' | 'extracted' | 'model' | 'alias';

export const KEYWORD_SOURCES: readonly KeywordSource[] = ['author', 'extracted', 'model', 'alias'];

export interface KeywordTerm {
  /** 原文术语，保持原语言与写法。 */
  term: string;
  /** 归一后的规范词。 */
  normalized: string;
  /** BCP-47 语言标签或 null。 */
  language: string | null;
  source: KeywordSource;
  /** 指向输入材料片段；模型推断词可以为空数组，但必须标明 source='model'。 */
  evidenceRefs: string[];
}

export interface KeywordIndex {
  topics: KeywordTerm[];
  methods: KeywordTerm[];
  tasks: KeywordTerm[];
  objects: KeywordTerm[];
  datasets: KeywordTerm[];
  metrics: KeywordTerm[];
  conclusions: KeywordTerm[];
  schemaVersion: string;
  /** 归一表版本，重建索引时用于失效旧结果。 */
  taxonomyVersion: string;
  builtAt: string;
  materialHash: string;
  provenance: Provenance;
}

export type KeywordIndexResult = ProviderResult<KeywordIndex>;

export interface KeywordQuery {
  topics?: string[];
  methods?: string[];
  datasets?: string[];
  /** 自由文本检索。 */
  text: string | null;
  limit: number;
}

export interface KeywordHit {
  identity: WorkIdentity;
  matchedTerms: string[];
  evidenceRefs: string[];
  /** 命中依据说明，便于用户复核。 */
  reason: string;
}

export type KeywordSearchResult = ProviderResult<KeywordHit[]>;

/** 展示给读者的可筛选标签数量上限，避免把索引直接铺满 UI。 */
export const MAX_READER_TAGS = 8;

/** 写入 Zotero 标签默认关闭；启用后也必须与用户标签隔离命名。 */
export const DEFAULT_WRITE_ZOTERO_TAGS = false;

export const USER_TAG_NAMESPACE = 'user';
export const PLUGIN_TAG_NAMESPACE = 'pe';

/** 插件写入的标签统一带命名空间前缀，避免与用户标签混淆。 */
export function namespacedTag(term: string): string {
  return `${PLUGIN_TAG_NAMESPACE}/${term}`;
}

export function createKeywordIndex(patch: Partial<KeywordIndex> & { provenance: Provenance }): KeywordIndex {
  return {
    topics: patch.topics ?? [],
    methods: patch.methods ?? [],
    tasks: patch.tasks ?? [],
    objects: patch.objects ?? [],
    datasets: patch.datasets ?? [],
    metrics: patch.metrics ?? [],
    conclusions: patch.conclusions ?? [],
    schemaVersion: patch.schemaVersion ?? '1.0.0',
    taxonomyVersion: patch.taxonomyVersion ?? '1',
    builtAt: patch.builtAt ?? patch.provenance.fetchedAt,
    materialHash: patch.materialHash ?? '',
    provenance: patch.provenance,
  };
}

/**
 * 向量检索扩展接口（v1.1.0）。
 *
 * 首版只定义接口、默认不启用：不实现、不依赖、也不在未配置时上传任何材料。
 * 将来启用时必须先经过 07 的预览与确认流程。
 */
export interface EmbeddingRequest {
  model: string;
  materials: { materialId: string; text: string }[];
}

export interface EmbeddingProvider {
  readonly id: string;
  /** 未配置时为 false，调用方据此降级为结构化检索。 */
  readonly enabled: boolean;
  embed(request: EmbeddingRequest, ctx: JobContext): Promise<ProviderResult<number[][]>>;
}

/** 每篇关键词数量上限（可配置）与读者可见标签数（可配置）的默认值。 */
export const DEFAULT_KEYWORDS_PER_ITEM = 10;
export const DEFAULT_READER_TAG_COUNT = 8;

/** 新词容器按词去重计数，默认容量 20；满了暂停整批。 */
export const DEFAULT_NEW_TERM_CAPACITY = 20;
