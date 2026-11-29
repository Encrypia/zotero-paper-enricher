import type { AbstractCandidate, KeywordCandidate } from '../contracts/abstract.js';
import type { WorkAffiliation } from '../contracts/affiliation.js';
import type { CitationStatistics } from '../contracts/citations.js';
import type { ProviderError } from '../contracts/errors.js';
import type { FulltextCandidate } from '../contracts/fulltext.js';
import type { CollectionRef, ItemRef, WorkIdentity } from '../contracts/identity.js';
import type { JobScope, JobScopeKind } from '../contracts/jobs.js';
import type { JournalMetric } from '../contracts/metrics.js';
import type { OutcomeStatus } from '../contracts/status.js';

/**
 * 界面层共用模型。
 *
 * 本文件只描述界面状态，不调用服务；所有网络与持久化行为都在控制器里
 * 通过 ServiceMap 完成，便于在 node:test 中直接验证状态机。
 */

/**
 * 范围模式。收藏夹与文库模式都要求调用方先给出条目列表（界面本身不枚举）。
 *
 * `library` 表示「整个文库」：在收藏夹树里右键「我的文库」（或群组文库根节点）时使用，
 * 这类节点没有 collectionKey，所以不能当成收藏夹处理。
 */
export type ScopeMode = 'selected_items' | 'collection' | 'collection_recursive' | 'library';

export interface ScopeSelection {
  mode: ScopeMode;
  items: ItemRef[];
  collection: CollectionRef | null;
  /** 收藏夹显示名；缺省时退回 collectionKey（只影响文案）。 */
  collectionLabel?: string | null;
}

export function dedupeItemRefs(items: readonly ItemRef[]): ItemRef[] {
  const seen = new Set<string>();
  const result: ItemRef[] = [];
  for (const item of items) {
    const key = `${item.libraryId}/${item.itemKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ libraryId: item.libraryId, itemKey: item.itemKey });
  }
  return result;
}

export function createScopeSelection(patch: Partial<ScopeSelection> = {}): ScopeSelection {
  return {
    mode: patch.mode ?? 'selected_items',
    items: dedupeItemRefs(patch.items ?? []),
    collection: patch.collection ?? null,
    collectionLabel: patch.collectionLabel ?? null,
  };
}

export function scopeIncludesSubcollections(scope: ScopeSelection): boolean {
  return scope.mode === 'collection_recursive';
}

export function scopeToJobScope(scope: ScopeSelection): JobScope {
  const kind: JobScopeKind = scope.mode === 'collection' || scope.mode === 'collection_recursive' ? 'collection' : 'selected_items';
  return {
    kind,
    itemRefs: dedupeItemRefs(scope.items),
    collection: scope.collection,
    includeSubcollections: scopeIncludesSubcollections(scope),
  };
}

/** 中文问题清单；空数组表示范围可用。 */
export function validateScope(scope: ScopeSelection): string[] {
  const issues: string[] = [];
  if (scope.mode === 'selected_items' && scope.items.length === 0) {
    issues.push('请先选择至少一篇文献');
  }
  if (scope.mode === 'collection' && !scope.collection) {
    issues.push('请从收藏夹右键进入，或先在 Zotero 中选择收藏夹');
  }
  if (scope.mode === 'collection_recursive' && !scope.collection) {
    issues.push('请从收藏夹右键进入，或先在 Zotero 中选择收藏夹');
  }
  // 整个文库：只要文库里有可处理的文献即可，不再要求选收藏夹。
  if (scope.mode === 'library' && scope.items.length === 0) {
    issues.push('这个文库中没有可处理的文献');
  }
  return issues;
}

export function describeScope(scope: ScopeSelection): string {
  if (scope.mode === 'selected_items') return `所选条目（${scope.items.length} 篇）`;
  if (scope.mode === 'library') {
    const name = scope.collectionLabel?.trim();
    return name ? `${name}（全部 ${scope.items.length} 篇）` : `整个文库（${scope.items.length} 篇）`;
  }
  const suffix = scope.mode === 'collection_recursive' ? '含子收藏夹' : '仅当前收藏夹';
  const name = scope.collectionLabel?.trim() || scope.collection?.collectionKey || '未选择';
  return `收藏夹 ${name}（${suffix}，${scope.items.length} 篇）`;
}

/** 补全窗口可选的字段。缺省全开，关闭后不查询、不渲染。 */
export const SCAN_FIELDS = ['abstract', 'keywords', 'fulltext', 'citations', 'metrics', 'affiliation'] as const;

export type ScanField = (typeof SCAN_FIELDS)[number];

export const SCAN_FIELD_LABELS: Readonly<Record<ScanField, string>> = {
  abstract: '摘要',
  keywords: '关键词',
  fulltext: '全文',
  citations: '引用与被引',
  metrics: '期刊指标',
  affiliation: '机构与国家',
};

export const SCAN_FIELD_HINTS: Readonly<Record<ScanField, string>> = {
  abstract: '只填空摘要，已有内容不覆盖',
  keywords: '从 OpenAlex 与 Europe PMC 取作者关键词，写成 pe/kw: 标签',
  fulltext: '只检测本地 PDF 的页数、可用性与题名匹配；下载请用右键「查找全文」',
  citations: '一跳有向边：参考文献与被引',
  metrics: '按期刊 ISSN 与论文年份查询',
  affiliation: '补全缺失机构与国家，保留已有信息',
};

export const SCAN_COLUMNS = [
  { key: 'abstract', group: 'abstract', id: 'field-abstract', label: '摘要' },
  { key: 'keywords', group: 'keywords', id: 'field-keywords', label: '关键词' },
  { key: 'fulltext', group: 'fulltext', id: 'field-fulltext', label: '全文' },
  { key: 'citing', group: 'citations', id: 'field-citations', label: '被引' },
  { key: 'referenced', group: 'citations', id: 'field-referenced', label: '文献' },
  { key: 'referenceOrder', group: 'citations', id: 'field-referenceOrder', label: '排序' },
  { key: 'top', group: 'metrics', id: 'field-top', label: 'Top' },
  { key: 'country', group: 'affiliation', id: 'field-country', label: '国家' },
  { key: 'institution', group: 'affiliation', id: 'field-affiliation', label: '机构' },
  // 期刊名称（publicationTitle）每个期刊论文条目都有，比期刊简称可靠；它本身不补写。
  { key: 'journalName', group: 'metrics', id: 'field-journalName', label: '期刊名称' },
  { key: 'quartile', group: 'metrics', id: 'field-metrics', label: '分区' },
  { key: 'impactFactor', group: 'metrics', id: 'field-impactFactor', label: 'IF' },
] as const;
export type ScanColumn = (typeof SCAN_COLUMNS)[number]['key'];

/**
 * 期刊名称、分区、IF 共用**一个**表头开关。
 *
 * 三列来自同一份期刊信息：识别到期刊后，分区与 IF 直接从期刊列表里取，
 * 拆成三个勾选框只会让用户以为可以单独抓 IF 而不抓分区，实际上来源是同一个查询。
 * 控制器里仍按列保存状态（便于按列定向补缺），界面这一层统一开/关。
 */
export const JOURNAL_METRIC_COLUMNS = ['journalName', 'quartile', 'impactFactor'] as const;

/** 表头上那个共用开关当前是否勾选：三列都启用才算勾选。 */
export function journalMetricColumnsEnabled(fields: FieldSelection): boolean {
  return JOURNAL_METRIC_COLUMNS.every(column => columnEnabled(fields, column));
}

export function columnEnabled(fields: FieldSelection, column: ScanColumn): boolean {
  const group = SCAN_COLUMNS.find(def => def.key === column)!.group;
  return fields[group] !== false && (fields.columns?.[column] ?? column !== 'referenceOrder');
}

export type FieldSelection = Record<Exclude<ScanField, 'affiliation' | 'keywords'>, boolean> & {
  affiliation?: boolean;
  /** 关键词列；省略时按默认开启（避免旧调用方全部改动）。 */
  keywords?: boolean;
  columns?: Partial<Record<ScanColumn, boolean>>;
};

export function createFieldSelection(patch: Partial<FieldSelection> = {}): FieldSelection {
  return {
    ...(patch.columns ? { columns: { ...patch.columns } } : {}),
    abstract: patch.abstract ?? true,
    keywords: patch.keywords ?? true,
    fulltext: patch.fulltext ?? true,
    // 默认开启：引用/被引数量要抓一次才有数据。
    citations: patch.citations ?? true,
    metrics: patch.metrics ?? true,
    affiliation: patch.affiliation ?? true,
  };
}

export function selectedFields(selection: FieldSelection): ScanField[] {
  return SCAN_FIELDS.filter((field) => selection[field]);
}

/** 任意一次服务调用的界面状态：区分“未查询”和“查过没有”。 */
export interface FieldState<T> {
  status: OutcomeStatus;
  value: T | null;
  error: ProviderError | null;
  note: string | null;
}

export function notQueried<T>(): FieldState<T> {
  return { status: 'not_requested', value: null, error: null, note: null };
}

export function fromResult<T>(result: {
  status: OutcomeStatus;
  value: T | null;
  error: ProviderError | null;
  note: string | null;
}): FieldState<T> {
  return {
    status: result.status,
    value: result.value,
    error: result.error,
    note: result.note,
  };
}

/** 引文扫描结果：统计用于展示，缓存标记用于判断缺口。 */
export interface CitationScanValue {
  statistics: CitationStatistics | null;
  cachedCiting: boolean;
  cachedReferenced: boolean;
}

/**
 * 库里已有的只读事实，供列表列展示。
 *
 * 扫描阶段顺带读取（机构/国家、简记、标签、已保存指标），只读不写；
 * 任何一项读不到都降级为空，不影响补全流程。
 */
export interface StoredFacts {
  affiliation: WorkAffiliation | null;
  metrics: JournalMetric[];
  /** 已缓存的一跳引文数量：citing=被引（别人引用本文），referenced=参考文献。 */
  citationCounts: { citing: number | null; referenced: number | null };
  /** 已经落到本地的关系条数（DOI 数）；用来显示「已导入 / 来源总数」。 */
  citationEdgeCounts?: { citing: number | null; referenced: number | null };
  /** 总次数已知也可能仍需继续抓取文献关系；旧调用方可不提供。 */
  citationPending?: { citing: boolean; referenced: boolean };
  referenceOrderConfirmed?: boolean;
}

export function emptyStoredFacts(): StoredFacts {
  return {
    affiliation: null,
    metrics: [],
    citationCounts: { citing: null, referenced: null },
  };
}

/** 条目路线（与 app/item-route.ts 的 ItemRoute 同形，ui 不反向依赖 app）。 */
export type ScanItemRoute = 'international' | 'chinese-journal' | 'thesis';

export interface ScannedItem {
  newlyCreated?:boolean;
  /** DOI 无效/示例测试/全来源无记录：补全跳过并标红。 */
  identityIssue?: import('../contracts/identity.js').IdentityIssueKind | null;
  pdfVerified?:boolean;
  pdfIssue?:PdfIdentityIssue|null;
  unsupportedReason?: string | null;
  /** 条目路线：中文期刊与学位论文不走海外库，界面据此给出说明。 */
  route?: ScanItemRoute | null;
  /** 路线对应的一句话说明，显示在题名下方。 */
  routeHint?: string | null;
  /** 中文库检索地址（已按学校代理包装）；仅中文期刊与学位论文有值。 */
  cnSearch?: readonly { label: string; url: string }[];
  fieldMessages?: Partial<Record<ScanField, string>>;
  item: ItemRef;
  label: string;
  year: number | null;
  journalTitle: string | null;
  /** 期刊名称（`publicationTitle`）；与期刊简称是两个字段，几乎每个期刊论文都有。 */
  journalName: string | null;
  identity: FieldState<WorkIdentity>;
  /** 条目当前已存的摘要正文；null 表示空。 */
  existingAbstract: string | null;
  abstract: FieldState<AbstractCandidate>;
  /** 作者关键词：与摘要分开查询。 */
  keywords: FieldState<KeywordCandidate>;
  /** 条目已有的关键词标签（已去掉 `pe/kw:` 前缀）。 */
  existingKeywords: string[];
  fulltext: FieldState<FulltextCandidate>;
  citations: FieldState<CitationScanValue>;
  metrics: FieldState<JournalMetric[]>;
  affiliation?: FieldState<WorkAffiliation>;
  stored: StoredFacts;
  /** 本地是否已有可读全文（打开窗口时由材料收集结果给出）。 */
  localFulltext: boolean;
  /** 本地全文页数；没有全文或未抽取到页数时为 null。 */
  localFulltextPages: number | null;
  /** 指标来自本地期刊缓存时为 true（不必再写一次）。 */
  metricsFromCache: boolean;
}

export interface PdfIdentityIssue {
  attachment:{libraryId:number;itemKey:string};
  itemTitle:string;itemDoi:string|null;pdfTitle:string;pdfDoi:string|null;checkedAt:string;
}

export function itemKeyOf(item: ItemRef): string {
  return `${item.libraryId}/${item.itemKey}`;
}

export function itemLabel(item: ItemRef): string {
  return item.itemKey;
}
