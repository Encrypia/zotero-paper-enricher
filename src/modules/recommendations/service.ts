import { toProviderError } from '../../contracts/errors.js';
import {
  itemRefKey,
  type CollectionRef,
  type ItemRef,
  type JournalIdentity,
  type WorkIdentity,
} from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import { createSelectedKeywordProbe } from './selected-keywords.js';
import { citationInfluence } from './citation-influence.js';
import type { AnnualCitations } from '../../contracts/citations.js';
import type { JournalMetric } from '../../contracts/metrics.js';
import { createProvenance } from '../../contracts/provenance.js';
import type {
  Recommendation,
  RecommendationReasonFact,
  RecommendationRequest,
  RecommendationResult,
  RecommendationScoreName,
  RecommendationStatusFlag,
} from '../../contracts/recommendations.js';
import {
  cancelled,
  failed,
  notFound,
  notRequested,
  partial,
  succeeded,
  type ProviderAttempt,
  type ProviderResult,
} from '../../contracts/results.js';
import type { RecommendationsService } from '../../contracts/services.js';
import { hasUsableValue } from '../../contracts/status.js';
import type { CitationBudget, CitationEdge } from '../../contracts/citations.js';
import type { ItemAddOutcome } from '../../contracts/storage.js';
import { describeDraftCoverage, resolveDraftCitations } from './draft.js';
import { describeRecommendation } from './explain.js';
import { addRecommendationToLibrary, planLibraryAdd } from './library.js';
import { buildCandidates, collectionLinkStrength, directSeedCount, dedupeEdges, type SeedGraph } from './graph.js';
import { mergeMetadata, workNeedsMetadata } from './metadata.js';
import { orderRecommendations, resolveRecommendationWeights, scoreCandidate } from './scoring.js';
import {
  DEFAULT_ALGORITHM_VERSION,
  DEFAULT_RECOMMENDATION_SETTINGS,
  normalizeBudget,
  type AddToLibraryRequest,
  type CandidateRecord,
  type DraftResolution,
  type LibraryAddPlan,
  type RecommendationSettings,
  type RecommendationsServiceDeps,
} from './types.js';
import { identitiesMatch, workKeyOrTitle } from './work-key.js';

export type RecommendationsServiceMethods = RecommendationsService & {
  recommendExcluding(request: RecommendationRequest, ctx: JobContext, seen: ReadonlySet<string>): Promise<RecommendationResult>;
  createSession(): { next(request: RecommendationRequest, ctx: JobContext): Promise<RecommendationResult> };
  /** 只用已计算事实生成可读说明，不发起任何 AI 请求。 */
  explain(recommendation: Recommendation): string;
  addToLibrary(request: AddToLibraryRequest, ctx: JobContext): Promise<ProviderResult<ItemAddOutcome>>;
  planAddToLibrary(
    work: WorkIdentity,
    target: CollectionRef | null,
    ctx: JobContext,
    existingItem?: ItemRef | null,
  ): Promise<ProviderResult<LibraryAddPlan>>;
  setStatus(
    work: WorkIdentity,
    flags: RecommendationStatusFlag[],
    ctx: JobContext,
  ): Promise<ProviderResult<RecommendationStatusFlag[]>>;
  clearStatus(work: WorkIdentity, ctx: JobContext): Promise<ProviderResult<RecommendationStatusFlag[]>>;
  getSettings(): RecommendationSettings;
  configureSettings(patch: Partial<RecommendationSettings>): RecommendationSettings;
};

interface SnapshotResult {
  available: boolean;
  items: ItemRef[];
  identities: WorkIdentity[];
  truncated: boolean;
  note: string | null;
}

interface ExpansionResult {
  citingWorkReferences: Map<string, CitationEdge[]>;
  referencedWorkCitations: Map<string, CitationEdge[]>;
  truncated: boolean;
  fetches: number;
}

interface MetricLookup {
  journalKnown: boolean;
  impactFactor: number | null;
  topJournal: boolean | null;
  source: string | null;
  failure: boolean;
  failureNote: string | null;
}

interface CitationCountLookup {
  annual?: AnnualCitations | null;
  count: number | null;
  source: string | null;
  failure: boolean;
  failureNote: string | null;
}

/** 本地初筛保留多少个候选进入精算（引用关系已在本地，只对这批抓被引与期刊指标）。 */
export const PREFILTER_LIMIT = 30;

/** ??????????????????????????????? */
const yieldToEventLoop = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

const UNKNOWN_MODE_NOTE = '未知的推荐模式，仅支持 not_in_collection 与 not_cited_in_draft';

const DRAFT_MISSING_NOTE =
  '未提供草稿引用清单，无法判断“未被草稿引用”；请先导入草稿清单（每行：标题 + 可选作者/年份）后重试。' +
  '本服务不会用“未收录”代替“未引用”。';

const NO_STATE_PORT_NOTE = '未注入推荐状态存储（RecommendationStatePort），无法保存或清除标记';

function clampPositive(value: number, fallback: number, min = 1): number {
  if (!Number.isFinite(value)) return fallback;
  const integer = Math.trunc(value);
  return integer < min ? min : integer;
}

function normalizeSettings(settings: RecommendationSettings): RecommendationSettings {
  return {
    weights: resolveRecommendationWeights(settings.weights),
    ifScale: Number.isFinite(settings.ifScale) && settings.ifScale > 0 ? settings.ifScale : 20,
    minimumDraftCoverage:
      Number.isFinite(settings.minimumDraftCoverage) && settings.minimumDraftCoverage >= 0
        ? Math.min(settings.minimumDraftCoverage, 1)
        : DEFAULT_RECOMMENDATION_SETTINGS.minimumDraftCoverage,
    maxNeighborExpansions: clampPositive(
      settings.maxNeighborExpansions,
      DEFAULT_RECOMMENDATION_SETTINGS.maxNeighborExpansions,
      0,
    ),
    maxCollectionItems: clampPositive(
      settings.maxCollectionItems,
      DEFAULT_RECOMMENDATION_SETTINGS.maxCollectionItems,
    ),
    maxSeedItems: clampPositive(settings.maxSeedItems, DEFAULT_RECOMMENDATION_SETTINGS.maxSeedItems),
    keywordProbeLimit: clampPositive(
      settings.keywordProbeLimit,
      DEFAULT_RECOMMENDATION_SETTINGS.keywordProbeLimit,
    ),
  };
}

function settingsFromDeps(deps: RecommendationsServiceDeps): RecommendationSettings {
  return normalizeSettings({
    weights: resolveRecommendationWeights(deps.weights),
    ifScale: deps.ifScale ?? DEFAULT_RECOMMENDATION_SETTINGS.ifScale,
    minimumDraftCoverage:
      deps.minimumDraftCoverage ?? DEFAULT_RECOMMENDATION_SETTINGS.minimumDraftCoverage,
    maxNeighborExpansions:
      deps.maxNeighborExpansions ?? DEFAULT_RECOMMENDATION_SETTINGS.maxNeighborExpansions,
    maxCollectionItems: deps.maxCollectionItems ?? DEFAULT_RECOMMENDATION_SETTINGS.maxCollectionItems,
    maxSeedItems: deps.maxSeedItems ?? DEFAULT_RECOMMENDATION_SETTINGS.maxSeedItems,
    keywordProbeLimit: deps.keywordProbeLimit ?? DEFAULT_RECOMMENDATION_SETTINGS.keywordProbeLimit,
  });
}

async function callService<T>(
  label: string,
  invoke: () => Promise<ProviderResult<T>>,
  attempts: ProviderAttempt[],
  notes: string[],
): Promise<ProviderResult<T>> {
  try {
    const result = await invoke();
    attempts.push(...result.attempts);
    // 依赖方没有留下 attempt 时补一条，保证失败原因可解释。
    if (!result.attempts.length && (result.status === 'failed' || result.status === 'partial')) {
      attempts.push({
        provider: label,
        status: result.status,
        error: result.error,
        durationMs: null,
        note: result.note,
      });
    }
    return result;
  } catch (error) {
    const providerError = toProviderError(error, label);
    attempts.push({ provider: label, status: 'failed', error: providerError, durationMs: null });
    notes.push(`${label} 调用失败：${providerError.message}`);
    return failed<T>(providerError);
  }
}

function failureCodes(attempts: readonly ProviderAttempt[]): string[] {
  const codes = new Set<string>();
  for (const attempt of attempts) {
    if (attempt.error) codes.add(attempt.error.code);
    else if (attempt.status !== 'success') codes.add(attempt.status);
  }
  return [...codes].sort();
}

function dedupeWorks(works: readonly WorkIdentity[]): WorkIdentity[] {
  const seen = new Set<string>();
  const result: WorkIdentity[] = [];
  for (const work of works) {
    const key = workKeyOrTitle(work);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(work);
  }
  return result;
}

function journalKey(journal: JournalIdentity): string | null {
  if (journal.issn) return `issn:${journal.issn.toLowerCase()}`;
  if (journal.issnL) return `issnl:${journal.issnL.toLowerCase()}`;
  if (journal.title?.trim()) return `title:${journal.title.trim().toLowerCase()}`;
  return null;
}

function pickImpactFactor(metrics: readonly JournalMetric[]): { value: number | null; top: boolean | null } {
  let best: JournalMetric | null = null;
  for (const metric of metrics) {
    if (metric.system !== 'jif' || metric.value === null) continue;
    if (!best) {
      best = metric;
      continue;
    }
    const currentYear = metric.metricYear ?? Number.NEGATIVE_INFINITY;
    const bestYear = best.metricYear ?? Number.NEGATIVE_INFINITY;
    if (currentYear > bestYear) best = metric;
  }
  let top: boolean | null = null;
  for (const metric of metrics) {
    if (metric.topJournal === true) {
      top = true;
      break;
    }
    if (metric.topJournal === false) top = false;
  }
  return { value: best?.value ?? null, top };
}

export function createRecommendationsService(
  deps: RecommendationsServiceDeps,
): RecommendationsServiceMethods {
  let settings = settingsFromDeps(deps);
  const algorithmVersion = deps.algorithmVersion ?? DEFAULT_ALGORITHM_VERSION;

  async function resolveSeedIdentities(
    refs: readonly ItemRef[],
    ctx: JobContext,
    attempts: ProviderAttempt[],
    notes: string[],
    degradations: string[],
  ): Promise<WorkIdentity[]> {
    const identities: WorkIdentity[] = [];
    for (const ref of refs.slice(0, settings.maxSeedItems)) {
      if (ctx.signal.aborted) break;
      const result = await callService(
        'storage',
        () => deps.storage.resolveIdentity(ref, ctx),
        attempts,
        notes,
      );
      if (hasUsableValue(result.status) && result.value) {
        identities.push(result.value);
        continue;
      }
      const note = `种子文献 ${ref.itemKey} 身份解析失败，已跳过`;
      notes.push(note);
      degradations.push(note);
    }
    return dedupeWorks(identities);
  }

  async function loadSnapshot(
    request: RecommendationRequest,
    ctx: JobContext,
    attempts: ProviderAttempt[],
    notes: string[],
    degradations: string[],
  ): Promise<SnapshotResult> {
    const empty: SnapshotResult = {
      available: false,
      items: [],
      identities: [],
      truncated: false,
      note: null,
    };
    if (!request.collection) return empty;
    if (!deps.collections) {
      const note = '缺少收藏夹读取能力（CollectionItemSource 未注入），无法判断“是否在收藏夹内”';
      notes.push(note);
      degradations.push(note);
      return { ...empty, note };
    }
    const collection = request.collection;
    const result = await callService(
      'collections',
      () => deps.collections!.listItems(collection, { includeSubcollections: request.includeSubcollections }, ctx),
      attempts,
      notes,
    );
    if (!hasUsableValue(result.status) || !result.value) {
      const note = `读取收藏夹内容失败：${result.error?.message ?? result.note ?? '来源未返回'}`;
      notes.push(note);
      degradations.push(note);
      return { ...empty, note };
    }
    const items = [...result.value];
    const truncated = items.length > settings.maxCollectionItems;
    const limited = truncated ? items.slice(0, settings.maxCollectionItems) : items;
    const identities: WorkIdentity[] = [];
    for (const item of limited) {
      if (ctx.signal.aborted) break;
      const resolved = await callService(
        'storage',
        () => deps.storage.resolveIdentity(item, ctx),
        attempts,
        notes,
      );
      if (hasUsableValue(resolved.status) && resolved.value) identities.push(resolved.value);
    }
    if (identities.length < limited.length) {
      const note = `收藏夹内 ${limited.length - identities.length} 个条目的身份无法解析，已跳过`;
      notes.push(note);
      degradations.push(note);
    }
    if (truncated) {
      const note = `收藏夹条目超过上限 ${settings.maxCollectionItems}，仅使用前 ${settings.maxCollectionItems} 个`;
      notes.push(note);
      degradations.push(note);
    }
    return {
      available: true,
      items: limited,
      identities: dedupeWorks(identities),
      truncated,
      note: null,
    };
  }

  async function expandNeighbors(
    graphs: readonly SeedGraph[],
    graphBudget: CitationBudget,
    ctx: JobContext,
    attempts: ProviderAttempt[],
    notes: string[],
  ): Promise<ExpansionResult> {
    const citingWorkReferences = new Map<string, CitationEdge[]>();
    const referencedWorkCitations = new Map<string, CitationEdge[]>();
    const visited = new Set<string>();
    let truncated = false;
    let fetches = 0;

    const expand = async (
      work: WorkIdentity,
      direction: 'references' | 'citations',
      target: Map<string, CitationEdge[]>,
    ): Promise<void> => {
      const key = workKeyOrTitle(work);
      const visitKey = `${direction}:${key}`;
      if (visited.has(visitKey)) return;
      visited.add(visitKey);
      const result = await callService(
        'citations',
        () => deps.citations.fetchEdges(work, direction, graphBudget, ctx),
        attempts,
        notes,
      );
      fetches += 1;
      if (hasUsableValue(result.status) && result.value) {
        target.set(key, dedupeEdges(result.value.edges));
      }
    };

    for (const graph of graphs) {
      if (ctx.signal.aborted) break;
      const citingWorks = dedupeWorks(
        graph.citations
          .filter((edge) => !edge.unresolved && identitiesMatch(edge.citedWork, graph.seed))
          .map((edge) => edge.citingWork),
      );
      let expanded = 0;
      for (const work of citingWorks) {
        if (expanded >= settings.maxNeighborExpansions) {
          truncated = true;
          break;
        }
        expanded += 1;
        await expand(work, 'references', citingWorkReferences);
      }

      const referencedWorks = dedupeWorks(
        graph.references
          .filter((edge) => !edge.unresolved && identitiesMatch(edge.citingWork, graph.seed))
          .map((edge) => edge.citedWork),
      );
      expanded = 0;
      for (const work of referencedWorks) {
        if (expanded >= settings.maxNeighborExpansions) {
          truncated = true;
          break;
        }
        expanded += 1;
        await expand(work, 'citations', referencedWorkCitations);
      }
    }

    return { citingWorkReferences, referencedWorkCitations, truncated, fetches };
  }

  async function lookupMetrics(
    work: WorkIdentity,
    ctx: JobContext,
    attempts: ProviderAttempt[],
    notes: string[],
    cache: Map<string, ProviderResult<JournalMetric[]>>,
  ): Promise<MetricLookup> {
    const key = journalKey(work.journal);
    if (!key) {
      return {
        journalKnown: false,
        impactFactor: null,
        topJournal: null,
        source: null,
        failure: false,
        failureNote: '期刊身份缺失，未查询指标',
      };
    }
    let result = cache.get(key);
    if (!result) {
      const years = work.year === null ? [] : [work.year];
      result = await callService(
        'metrics',
        () => deps.metrics.lookupJournal(work.journal, years, ctx),
        attempts,
        notes,
      );
      cache.set(key, result);
    }
    if (!hasUsableValue(result.status)) {
      const failure = result.status === 'failed';
      return {
        journalKnown: true,
        impactFactor: null,
        topJournal: null,
        source: null,
        failure,
        failureNote: failure
          ? `指标来源不可用：${result.error?.message ?? '未知错误'}`
          : '指标来源未返回数据',
      };
    }
    const metrics = result.value ?? [];
    const picked = pickImpactFactor(metrics);
    return {
      journalKnown: true,
      impactFactor: picked.value,
      topJournal: picked.top,
      source: metrics[0]?.provenance.provider ?? null,
      failure: false,
      failureNote: null,
    };
  }

  async function lookupCitationCount(
    work: WorkIdentity,
    ctx: JobContext,
    attempts: ProviderAttempt[],
    notes: string[],
  ): Promise<CitationCountLookup> {
    const result = await callService(
      'citations',
      () => deps.citations.statistics(work, ctx),
      attempts,
      notes,
    );
    if (!hasUsableValue(result.status) || !result.value) {
      const failure = result.status === 'failed';
      return {
        count: null,
        source: null,
        failure,
        failureNote: failure
          ? `被引次数不可用：${result.error?.message ?? '未知错误'}`
          : '被引次数未知（来源未返回）',
      };
    }
    return {
      count: result.value.citingWorks,
      source: result.value.preferredSource,
      annual: result.value.annualCitations ?? null,
      failure: false,
      failureNote: null,
    };
  }

  async function readFlags(
    work: WorkIdentity,
    request: RecommendationRequest,
    currentCollectionKeys: ReadonlySet<string>,
    ctx: JobContext,
    attempts: ProviderAttempt[],
    notes: string[],
    degradations: string[],
  ): Promise<RecommendationStatusFlag[]> {
    const flags = new Set<RecommendationStatusFlag>();
    if (deps.state) {
      const result = await callService('state', () => deps.state!.read(work, ctx), attempts, notes);
      if (hasUsableValue(result.status) && result.value) {
        for (const flag of result.value) flags.add(flag);
      }
    }
    const itemKey = itemRefKey(work.item);
    const inCurrentCollection = itemKey !== null && currentCollectionKeys.has(itemKey);
    if (work.item && !inCurrentCollection && deps.collections?.listContainingCollections) {
      const item = work.item;
      const result = await callService(
        'collections',
        () => deps.collections!.listContainingCollections!(item, ctx),
        attempts,
        notes,
      );
      if (hasUsableValue(result.status) && result.value) {
        const others = result.value.filter(
          (collection) =>
            !(
              request.collection &&
              collection.libraryId === request.collection.libraryId &&
              collection.collectionKey === request.collection.collectionKey
            ),
        );
        if (others.length) flags.add('in_other_collection');
      } else if (result.status === 'failed') {
        degradations.push('无法判断候选是否在其他收藏夹');
      }
    }
    return [...flags];
  }

  async function recommend(
    request: RecommendationRequest,
    ctx: JobContext,
    seen: ReadonlySet<string> = new Set(),
  ): Promise<RecommendationResult> {
    const attempts: ProviderAttempt[] = [];
    const notes: string[] = [];
    const degradations: string[] = [];

    if (ctx.signal.aborted) return cancelled<Recommendation[]>(attempts);
    if (request.mode !== 'not_in_collection' && request.mode !== 'not_cited_in_draft') {
      return notFound<Recommendation[]>([], UNKNOWN_MODE_NOTE);
    }
    if (request.mode === 'not_cited_in_draft' && !(request.draftCitationKeys?.length ?? 0)) {
      return notFound<Recommendation[]>([], DRAFT_MISSING_NOTE);
    }

    const budget = normalizeBudget(request.budget);
    if (request.budget && request.budget.depth > 1) {
      notes.push('首版只支持 depth=1，已按一跳引文计算（未扩展到二跳）');
      degradations.push('请求深度大于 1，首版只支持 depth=1，已按一跳计算，候选可能少于预期');
    }

    // 默认先用本地已存的引文图初筛，再对入选候选做深拓；request.prefilter === false 回到一跳全抓。
    const prefilter = request.prefilter !== false;

    const snapshot = await loadSnapshot(request, ctx, attempts, notes, degradations);
    if (ctx.signal.aborted) return cancelled<Recommendation[]>(attempts);

    let seeds: WorkIdentity[];
    if (request.seedItems.length) {
      seeds = await resolveSeedIdentities(request.seedItems, ctx, attempts, notes, degradations);
      if (!seeds.length) {
        return notFound<Recommendation[]>(attempts, '种子文献身份全部解析失败，无法生成推荐');
      }
    } else if (request.collection) {
      if (!snapshot.available) {
        return notFound<Recommendation[]>(attempts, snapshot.note ?? '无法读取收藏夹内容，无法生成推荐');
      }
      seeds = snapshot.identities;
      if (!seeds.length) {
        return notFound<Recommendation[]>(attempts, '当前收藏夹没有可解析的文献身份，无法生成推荐');
      }
    } else {
      return notFound<Recommendation[]>([], '未提供种子文献（seedItems）或收藏夹（collection），无法生成推荐');
    }
    if (ctx.signal.aborted) return cancelled<Recommendation[]>(attempts);

    const excludedItemKeys = new Set<string>();
    for (const ref of [...request.excludeItems, ...request.seedItems]) {
      const key = itemRefKey(ref);
      if (key) excludedItemKeys.add(key);
    }
    const collectionMemberKeys = new Set<string>();
    for (const identity of snapshot.identities) {
      const key = itemRefKey(identity.item);
      if (key) collectionMemberKeys.add(key);
    }
    const collectionMode = request.seedItems.length === 0 && request.collection !== null;
    const selectedSeeds = new Set(seeds.map((seed) => workKeyOrTitle(seed)));

    const isExcluded = (work: WorkIdentity): boolean => {
      const itemKey = itemRefKey(work.item);
      if (itemKey && excludedItemKeys.has(itemKey)) return true;
      if (selectedSeeds.has(workKeyOrTitle(work))) return true;
      if (collectionMode && itemKey && collectionMemberKeys.has(itemKey)) return true;
      return seeds.some((seed) => identitiesMatch(seed, work));
    };

    const graphBudget: CitationBudget = {
      depth: 1,
      maxEdges: Math.max(50, budget.maxCandidates * 5),
    };
    const graphs: SeedGraph[] = [];
    let budgetReached = false;
    let truncatedSources = 0;
    let graphFailures = 0;

    for (const seed of seeds) {
      if (ctx.signal.aborted) return cancelled<Recommendation[]>(attempts);
      const references = await callService(
        'citations',
        () => deps.citations.fetchEdges(seed, 'references', graphBudget, ctx, { cacheOnly: prefilter }),
        attempts,
        notes,
      );
      const citations = await callService(
        'citations',
        () => deps.citations.fetchEdges(seed, 'citations', graphBudget, ctx, { cacheOnly: prefilter }),
        attempts,
        notes,
      );
      if (!hasUsableValue(references.status)) graphFailures += 1;
      if (!hasUsableValue(citations.status)) graphFailures += 1;
      for (const page of [references.value, citations.value]) {
        if (!page) continue;
        if (page.budgetReached) budgetReached = true;
        truncatedSources += page.coverage.filter((coverage) => !coverage.exhausted).length;
      }
      graphs.push({
        seed,
        references: hasUsableValue(references.status) ? dedupeEdges(references.value?.edges ?? []) : [],
        citations: hasUsableValue(citations.status) ? dedupeEdges(citations.value?.edges ?? []) : [],
      });
    }

    const usableGraphs = graphs.filter(
      (graph) => graph.references.length > 0 || graph.citations.length > 0,
    );
    if (!usableGraphs.length && prefilter && !graphFailures) {
      return notFound<Recommendation[]>(
        attempts,
        '本地没有可用的引文缓存：请先对这批文献跑一次「补全引用与被引」，或关闭「先用本地数据初筛」后重试',
      );
    }
    if (!usableGraphs.length) {
      const codes = failureCodes(attempts);
      const note = graphFailures
        ? `引文来源不可用（${codes.join('、')}），未生成任何候选；请检查网络或稍后重试`
        : '引文图没有返回任何一跳引用/被引记录，无法生成候选';
      return notFound<Recommendation[]>(attempts, note);
    }
    if (graphFailures > 0) {
      const note = `${graphFailures} 次引文查询未成功（${
        failureCodes(attempts).join('、') || '未知原因'
      }），候选可能不全`;
      notes.push(note);
      degradations.push(note);
    }

    const expansion = prefilter
      ? { citingWorkReferences: new Map<string, CitationEdge[]>(), referencedWorkCitations: new Map<string, CitationEdge[]>(), truncated: false }
      : await expandNeighbors(usableGraphs, graphBudget, ctx, attempts, notes);
    if (ctx.signal.aborted) return cancelled<Recommendation[]>(attempts);

    const built = buildCandidates({
      seeds,
      graphs: usableGraphs,
      expansions: {
        citingWorkReferences: expansion.citingWorkReferences,
        referencedWorkCitations: expansion.referencedWorkCitations,
      },
      budgetReached,
      truncatedSources,
      expansionTruncated: expansion.truncated,
    });
    const stats = built.stats;
    if (stats.unresolvedEdges > 0) {
      notes.push(`${stats.unresolvedEdges} 条引用记录缺少可解析标识，已跳过`);
    }
    if (stats.inconsistentEdges > 0) {
      const note = `${stats.inconsistentEdges} 条引用记录方向与来源声明不符，已跳过`;
      notes.push(note);
      degradations.push(note);
    }
    if (stats.truncatedSources > 0) {
      degradations.push(`${stats.truncatedSources} 个引文来源未抓完，候选可能不全`);
    }
    if (stats.budgetReached) {
      degradations.push('引文抓取触及数量预算，候选不完整');
    }
    if (stats.expansionTruncated) {
      degradations.push('共同被引/共享参考文献受邻居扩展预算截断');
    }

    let candidates = built.candidates.filter((candidate) => !isExcluded(candidate.work));
    const excludedCount = built.candidates.length - candidates.length;
    if (excludedCount > 0) {
      notes.push(`已排除 ${excludedCount} 个候选（选中文献或收藏夹内已收录）`);
    }

    let draftResolution: DraftResolution | null = null;
    if (request.mode === 'not_cited_in_draft') {
      const knownWorks = dedupeWorks([
        ...seeds,
        ...snapshot.identities,
        ...candidates.map((entry) => entry.work),
      ]);
      draftResolution = resolveDraftCitations(request.draftCitationKeys ?? [], knownWorks, {
        minimumCoverage: settings.minimumDraftCoverage,
      });
      const draftNote = describeDraftCoverage(draftResolution);
      notes.push(draftNote);
      if (!draftResolution.sufficient) degradations.push(draftNote);
      const cited = draftResolution.citedKeys;
      const before = candidates.length;
      candidates = candidates.filter((candidate) => !cited.has(workKeyOrTitle(candidate.work)));
      if (candidates.length < before) {
        notes.push(`已排除 ${before - candidates.length} 个候选（草稿已引用）`);
      }
      if (!candidates.length) {
        return notFound<Recommendation[]>(
          attempts,
          `${draftNote}；剩余候选都在草稿引用清单中，没有可推荐的新文献`,
        );
      }
    }

    candidates = candidates.filter(candidate => !seen.has(workKeyOrTitle(candidate.work)));
    const poolSize = candidates.length;
    candidates.sort((left, right) => {
      const directDiff = directSeedCount(right.reasons) - directSeedCount(left.reasons);
      if (directDiff !== 0) return directDiff;
      const diff = collectionLinkStrength(right.reasons) - collectionLinkStrength(left.reasons);
      if (diff !== 0) return diff;
      return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
    });

    if (prefilter && candidates.length > PREFILTER_LIMIT) {
      candidates = candidates.slice(0, PREFILTER_LIMIT);
      const note = `本地初筛：候选池 ${poolSize} → 只对前 ${PREFILTER_LIMIT} 篇抓取被引与期刊指标`;
      notes.push(note);
      degradations.push(note);
    } else if (prefilter) {
      notes.push(`本地初筛：候选池 ${poolSize} 篇全部进入精算（未超 ${PREFILTER_LIMIT}）`);
    }

    const metricCache = new Map<string, ProviderResult<JournalMetric[]>>();
    const statusFlagsByKey = new Map<string, RecommendationStatusFlag[]>();
    const visible: CandidateRecord[] = [];
    // 「不感兴趣」的候选不占预算，但状态查询本身要有上限。
    const inspectionCap = Math.min(candidates.length, budget.maxCandidates * 3);
    let ignoredCount = 0;
    let inspected = 0;
    for (const candidate of candidates) {
      if (visible.length >= budget.maxCandidates || inspected >= inspectionCap) break;
      if (ctx.signal.aborted) return cancelled<Recommendation[]>(attempts);
      inspected += 1;
      const flags = await readFlags(
        candidate.work,
        request,
        collectionMemberKeys,
        ctx,
        attempts,
        notes,
        degradations,
      );
      statusFlagsByKey.set(candidate.key, flags);
      if (flags.includes('ignored')) {
        ignoredCount += 1;
        continue;
      }
      visible.push(candidate);
    }
    if (inspected < candidates.length) {
      const note = `候选数超过预算 ${budget.maxCandidates}，已按收藏夹内连接强度截断（原有 ${candidates.length} 个）`;
      notes.push(note);
      degradations.push(note);
    }
    if (ignoredCount > 0) {
      notes.push(`已跳过 ${ignoredCount} 个标记为「不感兴趣」的候选；如需重新推荐请先清除该标记`);
    }
    if (!visible.length) {
      return notFound<Recommendation[]>(attempts, notes.join('；') || '没有符合条件的新候选');
    }

    const baseCoverageNotes: string[] = ['候选来自一跳引用/被引（depth=1）'];
    if (stats.budgetReached) baseCoverageNotes.push('引文抓取触及数量预算，候选不完整');
    if (stats.truncatedSources > 0) {
      baseCoverageNotes.push(`${stats.truncatedSources} 个引文来源未抓完，候选可能不全`);
    }
    if (stats.expansionTruncated) {
      baseCoverageNotes.push('共同被引/共享参考文献受邻居扩展预算截断');
    }
    if (stats.unresolvedEdges > 0) {
      baseCoverageNotes.push(`${stats.unresolvedEdges} 条引用记录缺少可解析标识，未计入`);
    }
    if (draftResolution && !draftResolution.sufficient) {
      baseCoverageNotes.push('草稿覆盖不足：本条只能标为「疑似未被草稿引用」，不得判定为未引用');
    }

    // ???????????????? DOI???????/??/????????????? DOI?
    if (deps.workMetadata) {
      let fetched = 0;
      for (const candidate of visible) {
        if (ctx.signal.aborted) return cancelled<Recommendation[]>(attempts);
        if (!workNeedsMetadata(candidate.work)) continue;
        const metadata = await deps.workMetadata.fetch(candidate.work, ctx);
        if (metadata) candidate.work = mergeMetadata(candidate.work, metadata);
        // ???????????????????????????
        if (++fetched % 3 === 0) await yieldToEventLoop();
      }
    }

    const probeSelectedKeywords = createSelectedKeywordProbe(deps.storage, request.seedItems.length ? request.seedItems : seeds.flatMap(seed => seed.item ? [seed.item] : []), ctx);
    const recommendations: Recommendation[] = [];
    let scored = 0;
    for (const candidate of visible) {
      if (ctx.signal.aborted) return cancelled<Recommendation[]>(attempts);
      // ??????????????????????????????
      if (scored > 0 && scored % 3 === 0) await yieldToEventLoop();
      scored += 1;
      const keyword = candidate.work.title?.trim() ? await probeSelectedKeywords(candidate.work.title) : {count:null,relatedItemKeys:[],failure:false,failureNote:'无题名，未做关键词匹配'};
      // 关键词不再参与评分；它只作为「主题重叠」推荐理由展示。
      if (keyword.failure) degradations.push('关键词索引部分不可用，主题重叠理由可能缺失');
      const metric = await lookupMetrics(candidate.work, ctx, attempts, notes, metricCache);
      if (metric.failure) degradations.push('指标来源部分不可用，IF/Top 按 0 计');
      const citationCount = await lookupCitationCount(candidate.work, ctx, attempts, notes);
      if (citationCount.failure) degradations.push('被引次数来源部分不可用，被引按 0 计');

      const reasons: RecommendationReasonFact[] = [...candidate.reasons];
      const influence = citationInfluence(citationCount.count, citationCount.annual, candidate.work.year, ctx.now());
      if (influence.highCumulative) reasons.push({kind:'high_cumulative_citations',count:citationCount.count,relatedItemKeys:[],direction:null});
      if (influence.highRecent) reasons.push({kind:'high_recent_citations',count:influence.recentAverage,relatedItemKeys:[],direction:null,years:influence.years});
      if (metric.topJournal === true) reasons.push({kind:'top_journal',count:null,relatedItemKeys:[],direction:null});
      if (keyword.count !== null) {
        reasons.push({
          kind: 'topic_overlap',
          count: keyword.count,
          relatedItemKeys: keyword.relatedItemKeys,
          direction: null,
        });
      }

      const missingOverrides: Partial<Record<RecommendationScoreName, string>> = {};
      if (metric.failureNote && metric.journalKnown) {
        missingOverrides.impact_factor = metric.failureNote;
        missingOverrides.top_journal = metric.failureNote;
      }
      if (citationCount.failureNote) missingOverrides.cited_by = citationCount.failureNote;

      const score = scoreCandidate(
        {
          collectionLinkRaw: collectionLinkStrength(candidate.reasons),
          citedByCount: citationCount.count,
          citationInfluence: influence,
          citationSource: citationCount.source,
          annualCitationSource: citationCount.annual?.provider ?? null,
          impactFactor: metric.impactFactor,
          topJournal: metric.topJournal,
          journalKnown: metric.journalKnown,
        },
        { weights: settings.weights, ifScale: settings.ifScale, missingOverrides },
      );

      const statusFlags = statusFlagsByKey.get(candidate.key) ?? [];
      const coverageNotes = [...baseCoverageNotes];
      if(citationCount.annual) coverageNotes.push(`逐年引用来源：${citationCount.annual.provider}；抓取于${citationCount.annual.fetchedAt}；近期窗口${influence.years.join('、')}`);
      const itemKey = itemRefKey(candidate.work.item);
      if (itemKey && collectionMemberKeys.has(itemKey) && !collectionMode) {
        coverageNotes.push('已在当前收藏夹（本次只排除选中的文献）');
      } else if (candidate.work.item) {
        coverageNotes.push('已在文库，但不在当前收藏夹');
      } else {
        coverageNotes.push('不在文库');
      }
      if (citationCount.source) coverageNotes.push(`被引次数来源：${citationCount.source}`);
      if (metric.source) coverageNotes.push(`指标来源：${metric.source}`);

      recommendations.push({
        work: candidate.work,
        rank: 0,
        reasons,
        scoreParts: score.parts,
        totalScore: score.totalScore,
        algorithmVersion,
        missingData: score.missingData,
        statusFlags,
        coverageNotes,
      });
    }

    if (!recommendations.length) {
      return notFound<Recommendation[]>(attempts, notes.join('；') || '没有符合条件的新候选');
    }

    // 先看与多少篇已选论文直接相连，旧评分只作同关联数下的次级排序。
    const ordered = orderRecommendations(recommendations).sort((a,b) => directSeedCount(b.reasons)-directSeedCount(a.reasons));
    ordered.forEach((recommendation, index) => {
      recommendation.rank = index + 1;
    });

    const provenance = createProvenance({
      provider: 'recommendations',
      sourceUrl: null,
      fetchedAt: ctx.now(),
      method: 'citation-graph+keyword-index+journal-metrics',
      note: degradations.length ? degradations.join('；') : null,
    });

    if (degradations.length) {
      return partial<Recommendation[]>(ordered, provenance, degradations.join('；'), attempts);
    }
    return succeeded<Recommendation[]>(ordered, provenance, attempts);
  }

  const libraryDeps = { storage: deps.storage, collections: deps.collections };

  const notRequestedStatus: ProviderResult<RecommendationStatusFlag[]> = notRequested<
    RecommendationStatusFlag[]
  >([]);

  return {
    recommend,
    recommendExcluding: recommend,
    createSession() {
      const seen=new Set<string>();
      const graphs=new Map<string, Awaited<ReturnType<typeof deps.citations.fetchEdges>>>();
      const engine=createRecommendationsService({...deps,...settings,citations:{...deps.citations,async fetchEdges(identity,direction,budget,ctx){
        if(ctx.signal.aborted)return cancelled();
        const key=JSON.stringify([workKeyOrTitle(identity),direction,budget]);
        const saved=graphs.get(key);if(saved)return saved;
        const result=await deps.citations.fetchEdges(identity,direction,budget,ctx);
        if(result.value&&hasUsableValue(result.status))graphs.set(key,result);
        return result;
      }}});
      return {async next(request,ctx){
        const result=await engine.recommendExcluding(request,ctx,seen);
        if(!ctx.signal.aborted)for(const row of result.value??[])seen.add(workKeyOrTitle(row.work));
        return result;
      }};
    },
    explain: (recommendation: Recommendation) => describeRecommendation(recommendation),
    addToLibrary: (request, ctx) => addRecommendationToLibrary(request, libraryDeps, ctx),
    planAddToLibrary: (work, target, ctx, existingItem) =>
      planLibraryAdd(work, target, existingItem ?? work.item ?? null, libraryDeps, ctx),
    async setStatus(work, flags, ctx) {
      if (!deps.state) return { ...notRequestedStatus, note: NO_STATE_PORT_NOTE };
      return deps.state.write(work, flags, ctx);
    },
    async clearStatus(work, ctx) {
      if (!deps.state) return { ...notRequestedStatus, note: NO_STATE_PORT_NOTE };
      return deps.state.write(work, [], ctx);
    },
    getSettings: () => settings,
    configureSettings(patch) {
      settings = normalizeSettings({ ...settings, ...patch });
      return settings;
    },
  };
}
