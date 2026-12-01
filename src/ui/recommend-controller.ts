import type { JobContext, JobProgress } from '../contracts/jobs.js';
import { createJobProgress } from '../contracts/jobs.js';
import { createNullLogger } from '../contracts/logging.js';
import type { CollectionRef, ItemRef, WorkIdentity } from '../contracts/identity.js';
import { itemRefKey } from '../contracts/identity.js';
import type { MaterialCoverage } from '../contracts/material.js';
import type { CitationEdge } from '../contracts/citations.js';
import type { Provenance } from '../contracts/provenance.js';
import {
  DEFAULT_RECOMMENDATION_BUDGET,
  type Recommendation,
  type RecommendationReasonFact,
  type RecommendationRequest,
  type RecommendationResult,
  type RecommendationStatusFlag,
} from '../contracts/recommendations.js';
import type { ServiceMap } from '../contracts/services.js';
import {
  createLifecycleSnapshot,
  type LifecyclePhase,
  type LifecycleSnapshot,
  type StopReason,
} from '../contracts/state.js';
import type { OutcomeStatus } from '../contracts/status.js';
import type { UiPreferenceStore } from './settings-state.js';
import { describeImportStatus } from './display.js';
import { errorMessage, infoMessage, successMessage, warningMessage, type UiMessage } from './messages.js';
import { dedupeItemRefs, itemKeyOf } from './types.js';

/**
 * 推荐窗口：一次一批（默认 5），展示“本次依据”的文献列表与覆盖情况。
 *
 * 排除规则（用户确认）：只排除选中的那几篇（seedItems），不排除整个收藏夹内容；
 * 其余候选按状态用不同色调标注：已在当前收藏夹 / 在文库不在收藏夹 / 不在文库。
 */
export type CandidateStatus = 'in_current_collection' | 'in_library_elsewhere' | 'not_in_library' | 'unknown';

export type CandidateTone = 'success' | 'info' | 'muted';

export interface CandidateView {
  reasonFacts?: RecommendationReasonFact[];
  provenance?: Provenance | null;
  key: string;
  work: WorkIdentity;
  rank: number;
  score: number | null;
  citationCount: number | null;
  status: CandidateStatus;
  statusLabel: string;
  tone: CandidateTone;
  reasons: string[];
  missing: string[];
  coverage: string[];
  flags: RecommendationStatusFlag[];
  algorithmVersion: string;
}

export interface SeedMetrics {
  identity?: WorkIdentity | null;
  citationEdges?: CitationEdge[];
  citationSource?: string | null;
  citationFetchedAt?: string | null;
  abstractCharacters?: number | null;
  referencesCount?: number | null;
  citationsCount?: number | null;
  keywordCount?: number | null;
}

export interface SeedView extends SeedMetrics {
  item: ItemRef;
  label: string;
  coverage: MaterialCoverage;
  hasKeywords: boolean;
  note: string | null;
}

export type RecommendPhase = 'idle' | 'running' | 'ready' | 'failed' | 'cancelled';

/**
 * 推荐窗口相位 → canonical 生命周期（v1.7.0）。
 *
 * `ready` 表示“本批已完成、结果已显示”，对应 `done`；
 * 是否还能加载下一批由 `hasMore` 表达，不混进相位语义。
 */
export const RECOMMEND_PHASE_LIFECYCLE: Readonly<Record<RecommendPhase, LifecyclePhase>> = {
  idle: 'idle',
  running: 'running',
  ready: 'done',
  failed: 'stopped',
  cancelled: 'stopped',
};

/** 供 UI/日志/诊断读取的 canonical 视图。 */
export function recommendLifecycleSnapshot(state: RecommendWindowState, at: string): LifecycleSnapshot {
  const reason: StopReason | null =
    state.phase === 'cancelled' ? 'user_cancelled' : state.phase === 'failed' ? 'unknown' : null;
  const outcome: OutcomeStatus | null =
    state.phase === 'ready'
      ? 'success'
      : state.phase === 'cancelled'
        ? 'cancelled'
        : state.phase === 'failed'
          ? 'failed'
          : null;
  return createLifecycleSnapshot('recommend-window', RECOMMEND_PHASE_LIFECYCLE[state.phase], outcome, reason, at);
}

export interface RecommendWindowState {
  hasMore: boolean;
  phase: RecommendPhase;
  collection: CollectionRef | null;
  includeSubcollections: boolean;
  batchSize: number;
  seeds: SeedView[];
  candidates: CandidateView[];
  visibleCount: number;
  messages: UiMessage[];
  importedKeys: string[];
  progress: JobProgress;
}

const STATUS_TEXT: Readonly<Record<CandidateStatus, string>> = {
  in_current_collection: '已在当前收藏夹',
  in_library_elsewhere: '在文库，不在收藏夹',
  not_in_library: '不在文库',
  unknown: '状态未知',
};

const STATUS_TONE: Readonly<Record<CandidateStatus, CandidateTone>> = {
  in_current_collection: 'success',
  in_library_elsewhere: 'info',
  not_in_library: 'muted',
  unknown: 'muted',
};

export function classifyCandidate(
  work: WorkIdentity,
  collectionItemKeys: ReadonlySet<string> = new Set<string>(),
): CandidateStatus {
  if (!work.item) return 'not_in_library';
  const key = itemRefKey(work.item);
  if (key && collectionItemKeys.has(key)) return 'in_current_collection';
  // 默认模式已排除当前收藏夹收录项；仍在库说明在文库的其他位置。
  return 'in_library_elsewhere';
}

export function describeCandidateStatus(status: CandidateStatus): string {
  return STATUS_TEXT[status];
}

function countText(count: number | null): string {
  return count === null ? '' : ` ${count} 篇`;
}

export function formatReason(fact: RecommendationReasonFact): string {
  switch (fact.kind) {
    case 'cited_by_collection_item':
      return fact.direction === 'citations'
        ? `引用了${fact.count ?? '?'}篇选中文献`
        : fact.direction === 'references'
          ? `被${fact.count ?? '?'}篇选中文献引用`
          : `与${fact.count ?? '?'}篇选中文献有引用关联`;
    case 'shares_references':
      return `共享${fact.count ?? '?'}篇参考文献`;
    case 'co_cited':
      return `与${countText(fact.count)}文献共同被引`;
    case 'topic_overlap':
      return '主题重合';
    case 'high_cumulative_citations':
      return '累计高被引';
    case 'high_recent_citations':
      return '近期高被引';
    case 'top_journal':
      return '🔥Top期刊';
    case 'method_overlap':
      return '方法重合';
    default:
      return '相关';
  }
}

/** 只把选中的种子作为 seedItems 与 excludeItems；不追加整夹内容。 */
export function buildRecommendationRequest(input: {
  collection: CollectionRef | null;
  includeSubcollections: boolean;
  seeds: readonly ItemRef[];
  maxCandidates?: number;
  draftCitationKeys?: string[] | null;
}): RecommendationRequest {
  const seeds = dedupeItemRefs(input.seeds);
  const maxCandidates = input.maxCandidates ?? DEFAULT_RECOMMENDATION_BUDGET.maxCandidates;
  return {
    mode: 'not_in_collection',
    collection: input.collection,
    includeSubcollections: input.includeSubcollections,
    seedItems: seeds,
    excludeItems: seeds,
    draftCitationKeys: input.draftCitationKeys ?? null,
    budget: { depth: 1, maxCandidates },
  };
}

export function describeImportPlan(candidate: CandidateView): string {
  switch (candidate.status) {
    case 'in_library_elsewhere':
      return '将把文库中已有条目加入当前收藏夹（不新建条目）';
    case 'not_in_library':
      return '将在文库中新建条目并加入当前收藏夹';
    case 'in_current_collection':
      return '已在当前收藏夹，无需导入';
    default:
      return '状态未知，导入前请先确认条目位置';
  }
}

export interface RecommendControllerOptions {
  pageSource?: {reset(): void; next(request: RecommendationRequest, ctx: JobContext): Promise<RecommendationResult>};
  services: ServiceMap;
  preferences: UiPreferenceStore;
  now?: () => string;
  initialCollection?: CollectionRef | null;
  /** 默认库 ID；从文献库打开时用它决定导入目标。 */
  libraryId?: number;
  initialSeeds?: readonly ItemRef[];
  /** 当前收藏夹内已收录的条目键（libraryId/itemKey），由接线层提供。 */
  collectionItemKeys?: readonly string[];
  /** 取消看门狗时限（毫秒）；测试可调小，缺省 15 秒。 */
  cancelWatchdogMs?: number;
  createContext?: (jobId: string, signal: AbortSignal, onProgress: (update: Partial<JobProgress>) => void) => JobContext;
}

/** ?????????????????/??/???????????????? */
export const SEED_FACT_LIMIT = 10;

export interface RecommendController {
  readonly state: RecommendWindowState;
  subscribe(listener: (state: RecommendWindowState) => void): () => void;
  setContext(input: {
    collection?: CollectionRef | null;
    includeSubcollections?: boolean;
    batchSize?: number;
    seeds?: readonly (SeedMetrics & { item: ItemRef; label?: string; coverage?: MaterialCoverage; hasKeywords?: boolean; note?: string | null })[];
    collectionItemKeys?: readonly string[];
  }): void;
  run(): Promise<RecommendWindowState>;
  nextBatch(): void;
  /** 补齐种子的年份/题目/期刊/被引数（网络图与热度靠它们）。 */
  refreshSeeds(): Promise<RecommendWindowState>;
  planImport(key: string): string | null;
  /** target.collectionId ???/null = ????????? = ????????????? */
  importCandidate(key: string, target?: { libraryId?: number | null; collectionId?: string | null }): Promise<RecommendWindowState>;
  cancel(): void;
  dispose(): void;
}

export function createRecommendController(options: RecommendControllerOptions): RecommendController {
  const now = options.now ?? (() => new Date().toISOString());
  const listeners = new Set<(state: RecommendWindowState) => void>();
  let collectionItemKeys = new Set<string>(options.collectionItemKeys ?? []);
  let controller: AbortController | null = null;
  let jobCounter = 0;
  let appendPage = false;
  /** setContext 显式给出批次后，不再被全局「补全批量」偏好覆盖。 */
  let batchPinned = false;
  let starting = false;
  /** 正在补齐种子基本信息；run() 会先等它完成。 */
  let refreshing: Promise<RecommendWindowState> | null = null;
  /** 取消看门狗：推荐服务不响应 abort 时，界面不能永久停在“正在寻找”。 */
  let cancelWatchdog: ReturnType<typeof setTimeout> | null = null;
  /** 正在导入的候选键：防止同一候选被并发导入两次。 */
  const importing = new Set<string>();
  let state: RecommendWindowState = {
    hasMore: false,
    phase: 'idle',
    collection: options.initialCollection ?? null,
    includeSubcollections: false,
    batchSize: 5,
    seeds: (options.initialSeeds ?? []).map((item) => ({
      item,
      label: itemKeyOf(item),
      coverage: 'none',
      hasKeywords: false,
      note: null,
    })),
    candidates: [],
    visibleCount: 0,
    messages: [infoMessage('选择文献后点击“发现关联文献”；每次加载一批，按直接关联的已选篇数优先。')],
    importedKeys: [],
    progress: createJobProgress(0),
  };

  const notify = (): void => {
    for (const listener of [...listeners]) listener(state);
  };

  function push(message: UiMessage): void {
    state = { ...state, messages: [...state.messages, message].slice(-20) };
  }

  /** 取消后超过这个时间仍未结束，就恢复界面，避免取消按钮失效造成死锁。 */
  const CANCEL_WATCHDOG_MS = Math.max(1, options.cancelWatchdogMs ?? 15_000);
  const clearCancelWatchdog = (): void => {
    if (cancelWatchdog !== null) {
      clearTimeout(cancelWatchdog);
      cancelWatchdog = null;
    }
  };
  const armCancelWatchdog = (): void => {
    clearCancelWatchdog();
    if (typeof setTimeout !== 'function') return;
    cancelWatchdog = setTimeout(() => {
      cancelWatchdog = null;
      if (state.phase !== 'running') return;
      state = { ...state, phase: 'failed' };
      push(errorMessage(`停止超时：推荐服务未在 ${Math.round(CANCEL_WATCHDOG_MS / 1000)} 秒内响应，界面已恢复，可重新发起推荐。`));
      notify();
    }, CANCEL_WATCHDOG_MS);
    (cancelWatchdog as unknown as { unref?: () => void }).unref?.();
  };

  function makeContext(jobId: string, signal: AbortSignal): JobContext {
    return (
      options.createContext?.(jobId, signal, (update) => {
        state = { ...state, progress: { ...state.progress, ...update } };
        notify();
      }) ?? {
        jobId,
        signal,
        logger: createNullLogger(),
        now,
        reportProgress: (update) => {
          state = { ...state, progress: { ...state.progress, ...update } };
          notify();
        },
      }
    );
  }

  function toView(recommendation: Recommendation): CandidateView {
    const status = classifyCandidate(recommendation.work, collectionItemKeys);
    return {
      key: itemRefKey(recommendation.work.item) ?? recommendation.work.doi ?? recommendation.work.openAlexId ?? recommendation.work.semanticScholarId ?? recommendation.work.pmid ?? recommendation.work.arxivId ?? recommendation.work.title ?? String(recommendation.rank),
      work: recommendation.work,
      reasonFacts: recommendation.reasons,
      provenance: recommendation.provenance ?? null,
      rank: recommendation.rank,
      score: recommendation.totalScore,
      citationCount: recommendation.scoreParts.find(part => part.name === 'cited_by')?.rawValue ?? null,
      status,
      statusLabel: describeCandidateStatus(status),
      tone: STATUS_TONE[status],
        reasons: recommendation.reasons.filter(fact => fact.kind === 'cited_by_collection_item' || fact.kind === 'shares_references' || (fact.kind === 'topic_overlap' && (fact.count ?? 0) > 0) || fact.kind === 'high_cumulative_citations' || fact.kind === 'high_recent_citations' || fact.kind === 'top_journal').map(formatReason),
        missing: [...recommendation.missingData],
        coverage: [...recommendation.coverageNotes],
      flags: recommendation.statusFlags,
      algorithmVersion: recommendation.algorithmVersion,
    };
  }

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setContext(input) {
      if (state.phase === 'running') return;
      // 窗口显式给了批次（如推荐窗口固定 10 篇）就固定下来；没给就继续用全局偏好。
      if (input.batchSize !== undefined) batchPinned = true;
      options.pageSource?.reset();
      collectionItemKeys = new Set(input.collectionItemKeys ?? [...collectionItemKeys]);
      state = {
        ...state,
        phase: 'idle',
        collection: input.collection === undefined ? state.collection : input.collection,
        includeSubcollections: input.includeSubcollections ?? state.includeSubcollections,
        batchSize: Math.max(1, Math.trunc(input.batchSize ?? state.batchSize)),
        visibleCount: 0,
        seeds: input.seeds
          ? input.seeds.map((entry) => ({
              item: entry.item,
              identity: entry.identity ?? null,
              citationEdges: entry.citationEdges ?? [],
              citationSource: entry.citationSource ?? null,
              citationFetchedAt: entry.citationFetchedAt ?? null,
              label: entry.label ?? itemKeyOf(entry.item),
              coverage: entry.coverage ?? 'none',
              hasKeywords: entry.hasKeywords ?? false,
              abstractCharacters: entry.abstractCharacters ?? null,
              referencesCount: entry.referencesCount ?? null,
              citationsCount: entry.citationsCount ?? null,
              keywordCount: entry.keywordCount ?? null,
              note: entry.note ?? null,
            }))
          : state.seeds,
        candidates: [],
        hasMore: false,
      };
      notify();
    },
    /**
     * 补齐种子的基本信息（年份/题目/期刊/被引数）。
     *
     * 窗口从选中条目打开时，种子只带已缓存的属性；缺失的年份与期刊用本地身份补，
     * 被引数用引文统计补（每个种子至多一次请求）。失败不阻断推荐。
     */
    async refreshSeeds(): Promise<RecommendWindowState> {
      if (state.phase === 'running' || refreshing) return refreshing ?? state;
      const missing = state.seeds.filter(seed =>
        !seed.identity?.title || seed.identity.year === null || !seed.identity.journal.title || seed.citationsCount === null);
      if (!missing.length) return state;
      // 只补前若干个种子并逐个让出事件循环：种子多时补抓会拖慢整个窗口。
      const budget = missing.slice(0, SEED_FACT_LIMIT);
      const task = (async (): Promise<RecommendWindowState> => {
        const ctx = makeContext(`pe-ui-seed-facts-${(jobCounter += 1)}`, new AbortController().signal);
        const patched = new Map<string, Partial<SeedView>>();
        let index = 0;
        for (const seed of budget) {
          if (index++ > 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
          const patch: Partial<SeedView> = {};
          try {
            const resolved = await options.services.identity.resolve(seed.item, ctx);
            if (resolved.value) patch.identity = resolved.value;
          } catch { /* 本地身份解析失败时保留原值 */ }
          if (seed.citationsCount === null) {
            try {
              const stats = await options.services.citations.statistics(patch.identity ?? seed.identity ?? undefined as never, ctx);
              const count = stats.value?.citingWorks ?? null;
              if (count !== null) patch.citationsCount = count;
            } catch { /* 引文统计不可用时不填假数字 */ }
          }
          patched.set(itemKeyOf(seed.item), patch);
        }
        state = {
          ...state,
          seeds: state.seeds.map(seed => ({ ...seed, ...(patched.get(itemKeyOf(seed.item)) ?? {}) })),
        };
        notify();
        return state;
      })();
      refreshing = task.finally(() => { refreshing = null; });
      return refreshing;
    },

    async run() {
      // 种子信息还没补齐时先等它，避免网络图与热度缺数据。
      if (refreshing) await refreshing.catch(() => undefined);
      if (state.phase === 'running' || starting) return state;
      starting = true;
      const append=appendPage; appendPage=false;
      if(!append)options.pageSource?.reset();
      let prefs;
      try {
        prefs = await options.preferences.read();
      } catch (error) {
        starting = false;
        state = { ...state, phase: 'failed' };
        push(errorMessage(`读取推荐设置失败：${String(error)}`));
        notify();
        return state;
      }
      // 窗口通过 setContext 显式给出批次时以它为准（推荐窗口固定每次 10 篇），
    // 否则沿用「补全批量」偏好。
    const batchSize = batchPinned && state.batchSize > 0 ? state.batchSize : prefs.batchSize > 0 ? prefs.batchSize : state.batchSize;
      if (!state.collection && !state.seeds.length) {
        starting = false;
        push(warningMessage('请从收藏夹或文献右键进入，先确定推荐种子。'));
        notify();
        return state;
      }
      const request = buildRecommendationRequest({
        collection: state.collection,
        includeSubcollections: state.includeSubcollections,
        seeds: state.seeds.map((seed) => seed.item),
        ...(options.pageSource ? {maxCandidates:batchSize} : {}),
      });
      jobCounter += 1;
      controller = new AbortController();
      const ctx = makeContext(`pe-ui-recommend-${jobCounter}`, controller.signal);
      state = { ...state, phase: 'running', progress: createJobProgress(1) };
      notify();
      try {
        const result = await (options.pageSource?.next(request,ctx) ?? options.services.recommendations.recommend(request, ctx));
        if (controller.signal.aborted) {
          state = { ...state, phase: 'cancelled' };
          push(warningMessage('已取消本次推荐。'));
        } else if (!result.value && append && result.status==='not_found') {
          state = {...state,phase:'ready',hasMore:false};
          push(infoMessage('没有更多候选文献。'));
        } else if (!result.value) {
          state = { ...state, phase: 'failed' };
          push(errorMessage(`推荐失败：${result.error?.message ?? result.note ?? '来源未返回结果'}`));
        } else {
          const known = new Set(append ? state.candidates.map((view) => view.key) : []);
          /** 一页里命中“已在当前收藏夹”等的条目会被过滤，所以不足 5 条时继续翻页补齐。 */
          const mapRows = (value: readonly Recommendation[]): CandidateView[] => {
            const out: CandidateView[] = [];
            for (const row of value) {
              const view = toView({ ...row, provenance: row.provenance ?? result.provenance });
              if (view.status === 'in_current_collection') continue;
              if (known.has(view.key)) continue;
              known.add(view.key);
              out.push(view);
            }
            return out;
          };
          let views = mapRows(result.value);
          let hasMorePages = Boolean(options.pageSource && result.value.length >= batchSize);
          let guard = 0;
          // 只要还没凑够一批“不在当前收藏夹”的候选，就继续向服务端要下一页（最多 10 页，防死循环）。
          while (options.pageSource && views.length < batchSize && hasMorePages && guard < 10 && !controller.signal.aborted) {
            guard += 1;
            const more = await options.pageSource.next(request, ctx);
            if (!more.value || !more.value.length) { hasMorePages = false; break; }
            views.push(...mapRows(more.value));
            hasMorePages = more.value.length >= batchSize;
          }
          const combined = append ? [...state.candidates, ...views] : views;
          const directCount = (view: CandidateView) => new Set((view.reasonFacts ?? []).filter(f => f.kind === 'cited_by_collection_item').flatMap(f => f.relatedItemKeys)).size;
          combined.sort((a, b) => directCount(b) - directCount(a) || a.rank - b.rank);
          state = {
            ...state,
            phase: 'ready',
            candidates: combined,
            hasMore: Boolean(options.pageSource && hasMorePages),
            batchSize,
            visibleCount: options.pageSource ? combined.length : Math.min(batchSize, views.length),
            progress: { ...state.progress, completed: 1, currentLabel: null },
          };
          push(successMessage(options.pageSource ? `本次新增 ${views.length} 条候选。` : `本次返回 ${views.length} 条候选，先显示前 ${Math.min(batchSize, views.length)} 条。`));
          if (result.status === 'partial' || result.note) push(warningMessage(result.note ?? '引文来源仅部分覆盖，图中关系可能不完整。'));
        }
      } catch (error) {
        state = { ...state, phase: 'failed' };
        push(errorMessage(`推荐失败：${String(error)}`));
      }
      clearCancelWatchdog();
      controller = null;
      starting = false;
      notify();
      return state;
    },
    nextBatch() {
      if(options.pageSource){if(state.phase==='running'||starting||!state.hasMore)return;appendPage=true;void this.run();return;}
      const next = Math.min(state.candidates.length, state.visibleCount + state.batchSize);
      state = { ...state, visibleCount: next };
      notify();
    },
    planImport(key) {
      const candidate = state.candidates.find((entry) => entry.key === key);
      if (!candidate) return null;
      return describeImportPlan(candidate);
    },
    async importCandidate(key, target?: { libraryId?: number | null; collectionId?: string | null }) {
      const candidate = state.candidates.find((entry) => entry.key === key);
      if (!candidate) return state;
      // 同一候选正在导入时不重复发起：两个窗口/两次点击可能撞在一起。
      if (importing.has(key)) return state;
      importing.add(key);
      /**
       * 目标：
       * - `libraryId` 省略 → 用打开窗口时的目标收藏夹（或默认库）；
       * - `collectionId` 为空串/null → 只加入该文库、不放进任何收藏夹；
       * - 指定了另一个文库 → 只在该文库新建条目（收藏夹不跨库）。
       */
      const libraryId = target?.libraryId ?? state.collection?.libraryId ?? options.libraryId ?? 1;
      const collection = target === undefined
        ? state.collection
        : target.collectionId
          ? { libraryId, collectionKey: target.collectionId }
          : null;
      jobCounter += 1;
      const ctx = makeContext(`pe-ui-import-${jobCounter}`, new AbortController().signal);
      try {
        const result = collection
          ? candidate.status === 'in_library_elsewhere' && candidate.work.item
            ? await options.services.storage.addExistingItemToCollection(candidate.work.item, collection, ctx)
            : await options.services.storage.addItemFromIdentity(candidate.work, collection, ctx)
          : candidate.work.item
            // 已在文库的条目：目标只是「进文库」，已经满足。
            ? { value: { status: 'linked_existing' as const }, error: null }
            : await options.services.storage.addItemFromIdentity(candidate.work, null, ctx, { libraryId });
        if (!result.value) {
          push(errorMessage(`导入失败：${result.error?.message ?? '服务未返回结果'}`));
        } else {
          push(
            result.value.status === 'failed' || result.value.status === 'denied'
              ? errorMessage(describeImportStatus(result.value.status))
              : successMessage(describeImportStatus(result.value.status)),
          );
          if (result.value.status === 'created' || result.value.status === 'linked_existing') {
            state = { ...state, importedKeys: [...new Set([...state.importedKeys, key])] };
            // 加入成功后立刻把候选标成“已在文库”（并同步收藏夹归属），右侧不再显示“不在文库”。
            const added = 'item' in result.value ? result.value.item : null;
            if (added) {
              const addedKey = itemRefKey(added);
              const targetsCurrentCollection =
                collection !== null &&
                state.collection !== null &&
                collection.libraryId === state.collection.libraryId &&
                collection.collectionKey === state.collection.collectionKey;
              if (targetsCurrentCollection && addedKey) collectionItemKeys = new Set([...collectionItemKeys, addedKey]);
              state = {
                ...state,
                candidates: state.candidates.map((entry) => {
                  if (entry.key !== key) return entry;
                  const work = { ...entry.work, item: added };
                  const status = classifyCandidate(work, collectionItemKeys);
                  return { ...entry, work, status, statusLabel: describeCandidateStatus(status), tone: STATUS_TONE[status] };
                }),
              };
            }
          }
        }
      } catch (error) {
        push(errorMessage(`导入失败：${String(error)}`));
      } finally {
        importing.delete(key);
      }
      notify();
      return state;
    },
    cancel() {
      if (state.phase !== 'running') return;
      controller?.abort();
      push(warningMessage('正在停止推荐…'));
      notify();
      armCancelWatchdog();
    },
    dispose() {
      clearCancelWatchdog();
      controller?.abort();
      listeners.clear();
    },
  };
}
