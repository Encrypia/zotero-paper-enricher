import { wantedMetricSystems, selectedMetrics } from './scan-columns.js';
import { citationGraphPending } from '../contracts/citations.js';
import { columnEnabled } from './types.js';
import type { AbstractCandidate, KeywordCandidate } from '../contracts/abstract.js';
import type { WorkAffiliation } from '../contracts/affiliation.js';
import type { CitationScanValue, FieldSelection, ScanField, ScanItemRoute, ScannedItem, StoredFacts } from './types.js';
import { missingInformation } from './scan-needs.js';
import { mergeJournalMetrics, missingJournalSystems } from '../contracts/journal-cache.js';
import type { FulltextCandidate } from '../contracts/fulltext.js';
import type { ItemRef, WorkIdentity } from '../contracts/identity.js';
import { doiIssueOf } from '../contracts/identity.js';
import type { JournalMetric } from '../contracts/metrics.js';
import type { JobContext } from '../contracts/jobs.js';
import type { ProviderError } from '../contracts/errors.js';
import type { StoredCitationGraph } from '../contracts/storage.js';
import { toProviderError } from '../contracts/errors.js';
import type { ServiceMap } from '../contracts/services.js';
import { emptyStoredFacts, fromResult, itemKeyOf, itemLabel, notQueried } from './types.js';

/**
 * 缺口扫描：只读，不写库。
 *
 * 扫描阶段允许调用只读服务（身份、摘要候选、全文候选、引文统计、指标查询），
 * 但绝不调用 storage 的写入接口；写入全部留到“执行”阶段。
 * 扫描结果被“执行”复用，避免重复抓取。
 */
export interface ScanDeps {
  supportsItem?: (item: ItemRef) => Promise<boolean>;
  onField?: (row: ScannedItem, field: ScanField, running: boolean) => void;
  services: ServiceMap;
  /** 题名解析由接线层提供；缺省回退到条目键。 */
  resolveLabel?: (item: ItemRef) => string | null;
  /** 打开窗口时收集的本地事实（键为 `libraryId/itemKey`）。 */
  localFacts?: Record<string, {
    hasFulltext: boolean;
    fulltextPages?: number | null;
    unsupportedReason?: string | null;
    journalTitle?: string | null;
    route?: ScanItemRoute | null;
    routeHint?: string | null;
    /** 条目 DOI 与题名：补全前识别示例/测试 DOI，避免发起外部请求。 */
    doi?: string | null;
    title?: string | null;
    /** 条目已有的关键词标签（已去掉 `pe/kw:` 前缀）。 */
    keywordTags?: string[];
    cnSearch?: readonly { label: string; url: string }[];
  }>;
  /** 期刊信息缓存：命中则不必再查指标接口。 */
  journalCache?: { freshMetrics(journalKey: string): Promise<JournalMetric[] | null> };
}

export interface SkippedItem {
  item: ItemRef;
  reason: string;
}

export interface ScanOutcome {
  items: ScannedItem[];
  skipped: SkippedItem[];
  cancelled: boolean;
}

function blankItem(item: ItemRef, label: string): ScannedItem {
  return {
    item,
    label,
    identityIssue: null,
    year: null,
    journalTitle: null,
    journalName: null,
    identity: { ...notQueried<WorkIdentity>() },
    existingAbstract: null,
  existingKeywords: [],
  keywords: { ...notQueried<KeywordCandidate>() },
    abstract: { ...notQueried<AbstractCandidate>() },
    fulltext: { ...notQueried<FulltextCandidate>() },
    citations: { ...notQueried<CitationScanValue>() },
    metrics: { ...notQueried<JournalMetric[]>() },
    affiliation: { ...notQueried<WorkAffiliation>() },
    stored: emptyStoredFacts(),
    localFulltext: false,
    localFulltextPages: null,
    metricsFromCache: false,
    route: null,
    routeHint: null,
    cnSearch: [],
  };
}

async function unsupportedItem(item: ItemRef, deps: ScanDeps): Promise<ScannedItem | null> {
  const reason = deps.localFacts?.[itemKeyOf(item)]?.unsupportedReason
    ?? (deps.supportsItem && !await deps.supportsItem(item) ? '不支持该条目类型（只处理期刊论文与学位论文）' : null);
  return reason ? { ...blankItem(item, deps.resolveLabel?.(item) ?? itemLabel(item)), unsupportedReason: reason } : null;
}

function failedItem(item: ItemRef, label: string, error: ProviderError): ScannedItem {
  return { ...blankItem(item, label), identity: { status: 'failed', value: null, error, note: null } };
}

function isAborted(ctx: JobContext): boolean {
  return ctx.signal.aborted;
}

async function scanCitations(
  identity: WorkIdentity,
  ctx: JobContext,
  services: ServiceMap,
  fields: FieldSelection,
): Promise<ScannedItem['citations']> {
  if (services.storage.readCitationSummary) {
    const [citing, referenced] = await Promise.all([services.storage.readCitationSummary(identity, 'citations', ctx), services.storage.readCitationSummary(identity, 'references', ctx)]);
    const statistics = (!columnEnabled(fields,'citing') || citing.value?.count !== null && citing.value?.count !== undefined) && (!columnEnabled(fields,'referenced') || referenced.value?.count !== null && referenced.value?.count !== undefined)
      ? {status:'success' as const,value:null,error:null,note:null} : await services.citations.statistics(identity,ctx);
    return {status:statistics.status==='not_requested'?'not_found':statistics.status,value:{statistics:statistics.value,cachedCiting:!!citing.value&&!citing.value.pending,cachedReferenced:!!referenced.value&&!referenced.value.pending},error:statistics.error,note:statistics.note};
  }
  const citing = await services.storage.readCitationGraph(identity, 'citations', ctx);
  const referenced = await services.storage.readCitationGraph(identity, 'references', ctx);
  const statistics = (!columnEnabled(fields,'citing')&&!columnEnabled(fields,'referenced')) || graphCount(citing) !== null && graphCount(referenced) !== null
    ? {status:'success' as const,value:null,error:null,note:null}
    : await services.citations.statistics(identity, ctx);
  const cachedCiting = graphCount(citing) !== null && !citationGraphPending(citing.value);
  const cachedReferenced = graphCount(referenced) !== null && !citationGraphPending(referenced.value);
  const status = statistics.status === 'not_requested' ? 'not_found' : statistics.status;
  return {
    status,
    value: {
      statistics: statistics.value,
      cachedCiting,
      cachedReferenced,
    },
    error: statistics.error,
    note: statistics.status === 'not_requested' ? '未配置引文来源' : statistics.note,
  };
}

/** 保留单来源计数；抓到的关系数量不等于来源报告的总计数。 */
function graphCount(result: { status: string; value: StoredCitationGraph | null }): number | null {
  if (!['success', 'partial'].includes(result.status) || !result.value) return null;
  return result.value.counts.find(value=>value.count!==null&&Number.isInteger(value.count)&&value.count>=0)?.count ?? null;
}

async function scanMetrics(
  item: ItemRef,
  _identity: WorkIdentity,
  ctx: JobContext,
  deps: ScanDeps,
  fields: FieldSelection,
  knownMetrics: readonly JournalMetric[] = [],
): Promise<{ state: ScannedItem['metrics']; fromCache: boolean }> {
  const services = deps.services;
  const journal = await services.identity.resolveJournal(item, ctx);
  if (!journal.value) {
    return {
      state: { status: journal.status, value: null, error: journal.error, note: journal.note },
      fromCache: false,
    };
  }
  const journalKey = journal.value.issn ?? journal.value.issnL ?? journal.value.title ?? itemKeyOf(item);
  let cached: JournalMetric[] = [...knownMetrics];
  if (deps.journalCache) {
    try {
      cached = mergeJournalMetrics(cached, await deps.journalCache.freshMetrics(journalKey) ?? []);
    } catch {
      // 缓存读不到就照常查询
    }
  }
  const needed = missingJournalSystems(cached, wantedMetricSystems(fields));
  // 所选体系都已经在本地缓存里时直接复用，不再为了 Top 状态多查一次接口：
  // 同一期刊的多篇文献必须只查询一次，Top 标识由榜单与已存指标给出。
  if (cached.length && !needed.length) return { state: { status: 'success', value: cached, error: null, note: '来自本地期刊缓存，未查询' }, fromCache: true };
  if (fields.columns && columnEnabled(fields, 'top') && !cached.some(m => m.topJournal !== null) && !needed.includes('cas_major')) needed.push('cas_major');
  const result = await services.metrics.lookupJournal(journal.value, [], fields.columns ? { ...ctx, paperEnricherColumns: fields } as JobContext : ctx, { systems: needed });
  const merged = selectedMetrics(mergeJournalMetrics(cached, result.value ?? []), fields);
  return { state: merged.length && ['success', 'partial', 'not_found'].includes(result.status)
    ? { ...fromResult(result), status: result.status === 'not_found' ? 'partial' : result.status, value: merged }
    : fromResult(result), fromCache: false };
}

/** 与写入侧保持同一 key，才能读到已保存的指标。 */
function journalKeyOf(journal: WorkIdentity['journal'] | null | undefined, item: ItemRef): string {
  return journal?.issn ?? journal?.issnL ?? journal?.title ?? itemKeyOf(item);
}

/**
 * 读取库里已有的只读事实（机构/国家、已保存指标、已缓存引文）。
 * 任一项失败都降级为空：这些列只是参考，不能让扫描整体失败。
 *
 * 简记与标签不在这里读：它们属于 AI总结窗口，「条目信息补全」不处理也不展示。
 */
async function readStoredFacts(
  item: ItemRef,
  identity: WorkIdentity | null,
  ctx: JobContext,
  services: ServiceMap,
): Promise<StoredFacts> {
  const facts = emptyStoredFacts();

  const affiliationStore = services.storage.affiliations;
  if (affiliationStore) {
    const result = await affiliationStore.readAffiliation(item, ctx);
    if ((result.status === 'success' || result.status === 'partial') && result.value) {
      facts.affiliation = result.value as WorkAffiliation;
    }
  }

  const metricsStore = services.storage.metrics;
  if (metricsStore) {
    const result = await metricsStore.readMetrics(journalKeyOf(identity?.journal ?? null, item), ctx);
    if (result.status === 'success' && result.value) facts.metrics = [...result.value];
  }

  if (identity) {
    if (services.storage.readCitationSummary) {
      const [citing, referenced] = await Promise.all([services.storage.readCitationSummary(identity, 'citations', ctx),services.storage.readCitationSummary(identity, 'references', ctx)]);
      facts.citationCounts = {citing:citing.value?.count ?? null,referenced:referenced.value?.count ?? null};
      facts.citationEdgeCounts = {citing:citing.value?.edgeCount ?? null,referenced:referenced.value?.edgeCount ?? null};
      facts.citationPending = {citing:citing.value?.pending ?? true,referenced:referenced.value?.pending ?? true};
      facts.referenceOrderConfirmed = referenced.value?.referenceOrderConfirmed;
      return facts;
    }
    const [citing, referenced] = await Promise.all([
      services.storage.readCitationGraph(identity, 'citations', ctx),
      services.storage.readCitationGraph(identity, 'references', ctx),
    ]);
    facts.citationCounts = { citing: graphCount(citing), referenced: graphCount(referenced) };
    facts.citationEdgeCounts = { citing: citing.value?.edges.length ?? null, referenced: referenced.value?.edges.length ?? null };
    facts.citationPending = {citing:citationGraphPending(citing.value),referenced:citationGraphPending(referenced.value)};
  }

  return facts;
}

async function scanOne(
  item: ItemRef,
  fields: FieldSelection,
  ctx: JobContext,
  deps: ScanDeps,
): Promise<ScannedItem> {
  const { services } = deps;
  const identityResult = await services.identity.resolve(item, ctx);
  const identity = identityResult.value;
  const label = deps.resolveLabel?.(item) ?? identity?.title ?? itemLabel(item);

  const stored = await services.storage.readAbstract(item, ctx);
  const existingAbstract =
    (stored.status === 'success' || stored.status === 'partial') && stored.value?.text?.trim()
      ? stored.value.text
      : null;

  const base = blankItem(item, label);
  const scanned: ScannedItem = {
    ...base,
    year: identity?.year ?? null,
    journalTitle: identity?.journal.title ?? null,
    identity: fromResult(identityResult),
    existingAbstract,
    stored: await readStoredFacts(item, identity ?? null, ctx, services),
    localFulltext: deps.localFacts?.[itemKeyOf(item)]?.hasFulltext ?? false,
    localFulltextPages: deps.localFacts?.[itemKeyOf(item)]?.fulltextPages ?? null,
    existingKeywords: deps.localFacts?.[itemKeyOf(item)]?.keywordTags ?? [],
  };

  // 示例/测试 DOI、明显测试条目：补全前直接跳过，不发起任何外部请求。
  const identityIssue = doiIssueOf({
    doi: identity?.doi ?? deps.localFacts?.[itemKeyOf(item)]?.doi ?? null,
    title: identity?.title ?? deps.localFacts?.[itemKeyOf(item)]?.title ?? label,
  });
  if (identityIssue) {
    scanned.identityIssue = identityIssue;
    return scanned;
  }

  if (!identity) {
    scanned.abstract = { ...notQueried<AbstractCandidate>() };
    return scanned;
  }

  const missing = new Set(missingInformation(scanned, fields));
  if (missing.has('abstract')) {
    deps.onField?.(scanned, 'abstract', true);
    scanned.abstract = fromResult(await services.abstract.findAbstract(identity, ctx));
    deps.onField?.(scanned, 'abstract', false);
  }
  if (isAborted(ctx)) return scanned;

  if (missing.has('keywords') && services.abstract.findKeywords) {
    deps.onField?.(scanned, 'keywords', true);
    scanned.keywords = fromResult(await services.abstract.findKeywords(identity, ctx));
    deps.onField?.(scanned, 'keywords', false);
  }
  if (isAborted(ctx)) return scanned;

  // 全文列只做本地检测：不查询全文来源、不下载。页数/可用性/匹配由 scan-controller
  // 的检测步骤用 localFacts 与 PDF 核对记录组合，避免把「补全」变成第二个下载入口。
  if (missing.has('citations')) {
    deps.onField?.(scanned, 'citations', true);
    scanned.citations = await scanCitations(identity, ctx, services, fields);
    deps.onField?.(scanned, 'citations', false);
  }
  if (isAborted(ctx)) return scanned;

  if (missing.has('metrics')) {
    deps.onField?.(scanned, 'metrics', true);
    const metrics = await scanMetrics(item, identity, ctx, deps, fields, scanned.stored.metrics);
    scanned.metrics = metrics.state;
    scanned.metricsFromCache = metrics.fromCache;
    deps.onField?.(scanned, 'metrics', false);
  }
  if (!isAborted(ctx) && missing.has('affiliation') && !scanned.stored.affiliation?.manualEdited) {
    deps.onField?.(scanned, 'affiliation', true);
    scanned.affiliation = fromResult(await services.affiliation.findAffiliation(identity, ctx));
    deps.onField?.(scanned, 'affiliation', false);
  }
  return scanned;
}

/**
 * 本地快照：只读库里已有的状态，不联网、不写入。
 *
 * 打开窗口时用它填满列表，用户点「补充缺失」才发起查询与写入。
 */
async function scanLocalOne(item: ItemRef, ctx: JobContext, deps: ScanDeps): Promise<ScannedItem> {
  const { services } = deps;
  const itemKey = itemKeyOf(item);
  const localFulltext = deps.localFacts?.[itemKey]?.hasFulltext ?? false;
  const localFulltextPages = deps.localFacts?.[itemKey]?.fulltextPages ?? null;
  const localJournalTitle = deps.localFacts?.[itemKey]?.journalTitle ?? null;

  const identityResult = await services.storage.resolveIdentity(item, ctx);
  const identity = identityResult.value;
  const label = deps.resolveLabel?.(item) ?? identity?.title ?? itemLabel(item);
  const localFacts = deps.localFacts?.[itemKey];
  const identityIssue = doiIssueOf({
    doi: identity?.doi ?? localFacts?.doi ?? null,
    title: identity?.title ?? localFacts?.title ?? label,
  });

  const stored = await services.storage.readAbstract(item, ctx);
  const existingAbstract =
    (stored.status === 'success' || stored.status === 'partial') && stored.value?.text?.trim()
      ? stored.value.text
      : null;

  const empty = blankItem(item, label);
  const facts = await readStoredFacts(item, identity ?? null, ctx, services);
  const scanned: ScannedItem = {
    ...empty,
    identityIssue,
    year: identity?.year ?? null,
    journalTitle: identity?.journal.title ?? localJournalTitle,
    journalName: identity?.journal.title ?? localJournalTitle,
    route: deps.localFacts?.[itemKey]?.route ?? null,
    routeHint: deps.localFacts?.[itemKey]?.routeHint ?? null,
    cnSearch: deps.localFacts?.[itemKey]?.cnSearch ?? [],
    identity: fromResult(identityResult),
    existingAbstract,
    existingKeywords: deps.localFacts?.[itemKey]?.keywordTags ?? [],
    localFulltext,
    localFulltextPages,
    stored: facts,
  };

  // 引用列用同一批缓存图：有任一方向就视为已缓存。
  const cachedCiting = facts.citationCounts.citing !== null && !facts.citationPending?.citing;
  const cachedReferenced = facts.citationCounts.referenced !== null && !facts.citationPending?.referenced;
  scanned.citations = {
    status: cachedCiting || cachedReferenced ? 'success' : 'not_found',
    value: { statistics: null, cachedCiting, cachedReferenced },
    error: null,
    note: null,
  };
  return scanned;
}

export async function scanLocalItems(
  items: readonly ItemRef[],
  ctx: JobContext,
  deps: ScanDeps,
): Promise<ScanOutcome> {
  const scanned: ScannedItem[] = [];
  const skipped: SkippedItem[] = [];
  let cancelled = false;
  ctx.reportProgress({ total: items.length, completed: 0, succeeded: 0, failed: 0, skipped: 0, currentLabel: null });

  for (const [index, item] of items.entries()) {
    if (isAborted(ctx)) {
      cancelled = true;
      break;
    }
    const label = deps.resolveLabel?.(item) ?? itemLabel(item);
    try {
      scanned.push(await unsupportedItem(item, deps) ?? await scanLocalOne(item, ctx, deps));
    } catch (error) {
      // 读不到数据也要保留这一行：列表的条目集合不因读取失败而变化。
      scanned.push(blankItem(item, label));
      skipped.push({ item, reason: toProviderError(error, 'scan').message });
    }
    ctx.reportProgress({
      total: items.length,
      completed: index + 1,
      succeeded: 1,
      failed: 0,
      skipped: 0,
      currentLabel: label,
    });
  }

  return { items: scanned, skipped, cancelled };
}

/** 顺序扫描，每篇开始前检查取消信号；已取消时不启动新的抓取。 */
export async function scanItems(  items: readonly ItemRef[],
  fields: FieldSelection,
  ctx: JobContext,
  deps: ScanDeps,
): Promise<ScanOutcome> {
  const unique = items.slice();
  const scanned: ScannedItem[] = [];
  const skipped: SkippedItem[] = [];
  let cancelled = false;

  ctx.reportProgress({
    total: unique.length,
    completed: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    currentLabel: null,
  });

  for (const [index, item] of unique.entries()) {
    if (isAborted(ctx)) {
      cancelled = true;
      break;
    }
    const label = deps.resolveLabel?.(item) ?? itemLabel(item);
    let scannedItem: ScannedItem;
    try {
      scannedItem = await unsupportedItem(item, deps) ?? await scanOne(item, fields, ctx, deps);
    } catch (error) {
      scannedItem = failedItem(item, label, toProviderError(error, 'scan'));
    }
    scanned.push(scannedItem);
    const failed = scannedItem.identity.status === 'failed';
    ctx.reportProgress({
      total: unique.length,
      completed: index + 1,
      succeeded: failed ? 0 : 1,
      failed: failed ? 1 : 0,
      skipped: 0,
      currentLabel: scannedItem.label,
    });
    if (isAborted(ctx)) {
      cancelled = true;
      break;
    }
  }

  return { items: scanned, skipped, cancelled };
}
