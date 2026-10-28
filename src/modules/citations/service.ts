import {
  createCitationCoverage,
  type CitationBudget,
  type CitationCoverage,
  type CitationDirection,
  type CitationEdge,
  type CitationGraphPage,
  type CitationResult,
  type CitationSourceCount,
  type CitationStatistics,
} from '../../contracts/citations.js';
import type { ProviderError } from '../../contracts/errors.js';
import type { WorkIdentity } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import { createProvenance } from '../../contracts/provenance.js';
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
import type { CitationsService } from '../../contracts/services.js';
import type { OutcomeStatus } from '../../contracts/status.js';
import { TaskCancelledError, isAborted, sleepWithSignal } from '../../core/cancellation.js';
import { ProviderFailureError, failureFrom } from '../../core/failure.js';
import { backoffDelay } from '../../core/retry.js';
import type { CitationServiceDependencies, SleepFn } from './deps.js';
import { citationError } from './errors.js';
import { createDefaultCitationProviders } from './providers/defaults.js';
import { stripUrlSecrets } from './providers/http.js';
import { readCitationSettings } from './settings.js';
import type { CitationProvider, CitationProviderEdgePage } from './types.js';
import { dedupeEdges, enforceEdgeDirection, workKey } from './work-key.js';
import { createResumableCitationFetcher } from './resume.js';

const DEFAULT_PAGE_SIZE = 50;
const DEFAULT_RETRY_ATTEMPTS = 2;
const DEFAULT_BLOCK_MS = 5 * 60_000;

/** 单来源计数的完整明细；契约的 CitationSourceCount 只能容纳一个数字，这里不丢参考文献计数。 */
export interface CitationStatisticsSourceDetail {
  citingWorksByYear?: { year: number; count: number }[] | null;
  provider: string;
  label: string;
  citingWorks: number | null;
  referencedWorks: number | null;
  sourceUrl: string | null;
  fetchedAt: string;
  error: ProviderError | null;
}

export interface CitationStatisticsDetail {
  work: WorkIdentity;
  perSource: CitationStatisticsSourceDetail[];
  statistics: CitationStatistics;
}

/** 契约之外、供 11/12 使用的扩展方法；不改变 CitationsService 的签名。 */
export interface CitationsServiceWithDetail extends CitationsService {
  statisticsDetail(
    identity: WorkIdentity,
    ctx: JobContext,
  ): Promise<ProviderResult<CitationStatisticsDetail>>;
}

interface ProviderRun {
  providerId: string;
  label: string;
  edges: CitationEdge[];
  coverage: CitationCoverage;
  error: ProviderError | null;
  durationMs: number;
}

export function createCitationsService(deps: CitationServiceDependencies): CitationsServiceWithDetail {
  const providers = deps.providers ?? createDefaultCitationProviders({ http: deps.http, timeoutMs: deps.timeoutMs });
  const providerById = new Map<string, CitationProvider>(providers.map((provider) => [provider.id, provider]));
  const sleep: SleepFn = deps.sleep ?? sleepWithSignal;
  const pageSize = Math.max(1, Math.trunc(deps.pageSize ?? DEFAULT_PAGE_SIZE));
  const maxPagesPerProvider = deps.maxPagesPerProvider === undefined ? Number.POSITIVE_INFINITY : Math.max(1, Math.trunc(deps.maxPagesPerProvider));
  const retryAttempts = Math.max(1, Math.trunc(deps.retryAttempts ?? DEFAULT_RETRY_ATTEMPTS));
  const retryBaseDelayMs = deps.retryBaseDelayMs ?? 400;
  const retryMaxDelayMs = deps.retryMaxDelayMs ?? 4_000;
  const blockDurationMs = deps.blockDurationMs ?? DEFAULT_BLOCK_MS;
  const resumable = deps.storage ? createResumableCitationFetcher({deps,providers:providerById,pageSize,credentials:resolveCredential,page:async(provider,action,ctx)=>{await waitForRate(provider.id,ctx);return callProvider(provider.id,action,ctx);}}) : null;

  /** 只重试超时与 5xx 一次；429、401/403 与无效响应都不重试。 */
  async function callProvider<T>(
    providerId: string,
    action: () => Promise<T>,
    ctx: JobContext,
  ): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        if (ctx.signal.aborted) throw new TaskCancelledError();
        // Some injected/native providers do not reject promptly on abort. End the
        // caller immediately; their late result cannot reach checkpoint writes.
        return await new Promise<T>((resolve,reject) => {
          const abort = () => reject(new TaskCancelledError());
          ctx.signal.addEventListener('abort',abort,{once:true});
          Promise.resolve().then(() => { if(ctx.signal.aborted) throw new TaskCancelledError(); return action(); }).then(resolve,reject).finally(() => ctx.signal.removeEventListener('abort',abort));
        });
      } catch (error) {
        if (isAborted(ctx.signal)) throw error;
        const providerError = failureFrom(error, providerId);
        if (!providerError.retryable || attempt >= retryAttempts) {
          throw new ProviderFailureError(providerError);
        }
        await sleep(backoffDelay(attempt, retryBaseDelayMs, retryMaxDelayMs), ctx.signal);
      }
    }
  }

  async function waitForRate(providerId: string, ctx: JobContext): Promise<void> {
    const limiter = deps.rateLimiter;
    if (!limiter) return;
    const delay = limiter.delayFor(providerId);
    if (delay > 0) await sleep(delay, ctx.signal);
    limiter.record(providerId);
  }

  async function resolveCredential(
    credentialRef: string | null,
    providerLabel: string,
    notes: string[],
  ): Promise<string | null> {
    if (!credentialRef) return null;
    const resolver = deps.credentials;
    if (!resolver) {
      notes.push(`${providerLabel} 配置了 credentialRef 但未提供凭据解析器，已按无密钥请求`);
      return null;
    }
    try {
      const value = await resolver.resolve(credentialRef);
      if (!value) notes.push(`${providerLabel} 的 credentialRef 未解析到密钥，已按无密钥请求`);
      return value;
    } catch {
      notes.push(`${providerLabel} 的凭据解析失败，已按无密钥请求`);
      return null;
    }
  }

  async function runProvider(
    provider: CitationProvider,
    credentialRef: string | null,
    identity: WorkIdentity,
    direction: CitationDirection,
    maxEdges: number,
    collectedCount: number,
    ctx: JobContext,
    notes: string[],
  ): Promise<{ run: ProviderRun; collected: number; budgetReached: boolean; corrections: number }> {
    const credential = await resolveCredential(credentialRef, provider.label, notes);
    const startedAt = Date.now();
    let cursor: string | null = null;
    let fetched = 0;
    let exhausted = false;
    let truncatedReason: string | null = null;
    let pages = 0;
    let providerError: ProviderError | null = null;
    let reportedCount: number | null = null;
    const edges: CitationEdge[] = [];
    let corrections = 0;
    let budgetReached = false;
    let total = collectedCount;
    const visited = new Set<string>();

    while (total < maxEdges && pages < maxPagesPerProvider) {
      if (isAborted(ctx.signal)) break;
      const cursorKey = cursor ?? '<first>';
      if (visited.has(cursorKey)) {truncatedReason='来源返回循环游标，已停止';break;}
      visited.add(cursorKey);
      const remaining = maxEdges - total;
      const limit = Math.min(remaining, pageSize);
      let page: CitationProviderEdgePage;
      try {
        await waitForRate(provider.id, ctx);
        page = await callProvider(
          provider.id,
          () =>
            provider.fetchPage({
              identity,
              direction,
              cursor,
              resumeOffset: fetched,
              limit,
              signal: ctx.signal,
              credential,
              fetchedAt: ctx.now(),
            }),
          ctx,
        );
      } catch (error) {
        if (isAborted(ctx.signal)) break;
        providerError = failureFrom(error, provider.id);
        if (providerError.code === 'rate_limited') {
          deps.rateLimiter?.block(provider.id, Date.now() + blockDurationMs);
          notes.push(`${provider.label} 命中限流（429），当前批次跳过该来源`);
        } else if (providerError.code === 'access_denied') {
          notes.push(`${provider.label} 拒绝访问（HTTP ${providerError.httpStatus ?? '401/403'}），当前批次跳过该来源`);
        } else {
          notes.push(`${provider.label} 请求失败：${providerError.message}`);
        }
        break;
      }

      let accepted = 0;
      for (const rawEdge of page.edges) {
        if (total + accepted >= maxEdges) break;
        const enforced = enforceEdgeDirection(rawEdge, identity, direction);
        if (enforced.corrected) corrections += 1;
        edges.push(enforced.edge);
        accepted += 1;
      }
      total += accepted;
      fetched += accepted;
      pages += 1;
      reportedCount = page.reportedCount ?? reportedCount;
      if (page.truncatedReason) truncatedReason = page.truncatedReason;
      if (page.note) notes.push(`${provider.label}：${page.note}`);
      exhausted = page.exhausted || page.nextCursor === null;
      cursor = page.nextCursor;
      if (exhausted) {
        cursor = null;
        break;
      }
      if (total >= maxEdges) {
        budgetReached = true;
        truncatedReason ??= '达到本次关系数量预算，可继续抓取';
        break;
      }
      if (pages >= maxPagesPerProvider) {
        truncatedReason = truncatedReason ?? `达到每来源分页上限 ${maxPagesPerProvider} 页`;
      }
    }

    if (isAborted(ctx.signal)) {
      return {
        run: {
          providerId: provider.id,
          label: provider.label,
          edges,
          coverage: createCitationCoverage({ provider: provider.id, cursor, fetched, exhausted, truncatedReason }),
          error: providerError,
          durationMs: Date.now() - startedAt,
        },
        collected: total,
        budgetReached,
        corrections,
      };
    }

    if (!exhausted && cursor !== null && truncatedReason === null) {
      truncatedReason = Number.isFinite(maxPagesPerProvider) ? `达到每来源分页上限 ${maxPagesPerProvider} 页` : '来源尚未完成';
    }
    if (reportedCount !== null && reportedCount > fetched) {
      notes.push(`${provider.label} 报告总量 ${reportedCount}，本次仅取 ${fetched} 条`);
    }

    return {
      run: {
        providerId: provider.id,
        label: provider.label,
        edges,
        coverage: createCitationCoverage({ provider: provider.id, cursor, fetched, exhausted, truncatedReason }),
        error: providerError,
        durationMs: Date.now() - startedAt,
      },
      collected: total,
      budgetReached,
      corrections,
    };
  }

  async function fetchEdges(
    identity: WorkIdentity,
    direction: CitationDirection,
    budget: CitationBudget,
    ctx: JobContext,
  ): Promise<CitationResult> {
    if (resumable) return resumable(identity,direction,budget,ctx);
    const settings = await readCitationSettings(deps.settings);
    if (!settings.enabled) {
      const result = notRequested<CitationGraphPage>();
      result.note = '引用与被引字段已在设置中关闭，未发起请求';
      return result;
    }
    const maxEdges = Math.max(0, Math.trunc(budget.maxEdges));
    if (maxEdges === 0) return notFound([], '边数预算为 0，未发起请求');

    const notes: string[] = [];
    const attempts: ProviderAttempt[] = [];
    const runs: ProviderRun[] = [];
    const usable: { provider: CitationProvider; credentialRef: string | null }[] = [];
    if (settings.providers.length === 0) {
      return notFound(attempts, '设置里没有启用的引用来源');
    }
    for (const selection of settings.providers) {
      const provider = providerById.get(selection.id);
      if (!provider) {
        notes.push(`来源 ${selection.id} 在当前版本未实现，已忽略`);
        continue;
      }
      if (!provider.supports(direction)) {
        notes.push(
          `${provider.label} 不提供${direction === 'citations' ? '被引' : '参考文献'}方向，已跳过`,
        );
        continue;
      }
      usable.push({ provider, credentialRef: selection.credentialRef });
    }
    if (!usable.length) {
      return notFound(attempts, notes.join('；') || '当前启用的来源都不支持该方向');
    }

    let collected = 0;
    let budgetReached = false;
    let corrections = 0;
    let firstError: ProviderError | null = null;

    for (const [index, entry] of usable.entries()) {
      const { provider } = entry;
      if (isAborted(ctx.signal)) {
        attempts.push({ provider: provider.id, status: 'cancelled', error: null, durationMs: null });
        return cancelled(attempts);
      }
      if (collected >= maxEdges) {
        budgetReached = true;
        break;
      }
      if (deps.rateLimiter?.isBlocked(provider.id)) {
        const error = citationError(
          'rate_limited',
          '该来源处于限流跳过状态，当前批次不再请求',
          provider.id,
        );
        notes.push(`${provider.label} 处于限流跳过状态`);
        attempts.push({ provider: provider.id, status: 'failed', error, durationMs: null });
        if (!firstError) firstError = error;
        continue;
      }

      const outcome = await runProvider(
        provider,
        entry.credentialRef,
        identity,
        direction,
        maxEdges,
        collected,
        ctx,
        notes,
      );
      runs.push(outcome.run);
      collected = outcome.collected;
      corrections += outcome.corrections;
      if (outcome.budgetReached) budgetReached = true;
      if (isAborted(ctx.signal)) {
        attempts.push({ provider: provider.id, status: 'cancelled', error: null, durationMs: outcome.run.durationMs });
        return cancelled(attempts);
      }

      const { run } = outcome;
      if (run.error) {
        if (!firstError) firstError = run.error;
      }
      const status: OutcomeStatus = run.error
        ? run.edges.length > 0
          ? 'partial'
          : 'failed'
        : run.coverage.truncatedReason
          ? 'partial'
          : 'success';
      attempts.push({
        provider: run.providerId,
        status,
        error: run.error,
        durationMs: run.durationMs,
      });
      if (!run.error && run.edges.length === 0) notes.push(`${run.label} 没有返回引用记录`);
      ctx.reportProgress({ total: usable.length, completed: index + 1 });
    }

    if (isAborted(ctx.signal)) return cancelled(attempts);

    const edges = dedupeEdges(runs.flatMap((run) => run.edges));
    if (edges.length === 0) {
      if (attempts.length > 0 && attempts.every((attempt) => attempt.status === 'failed' || attempt.status === 'cancelled')) {
        if (firstError) return failed(firstError, attempts);
      }
      return notFound(attempts, notes.join('；') || '各来源都没有返回引用记录');
    }

    const anyExhausted = runs.some((run) => run.coverage.exhausted);
    const incomplete = runs.some(
      (run) => !run.coverage.exhausted || run.coverage.truncatedReason !== null || run.error !== null,
    );
    const noteParts: string[] = [];
    noteParts.push(`来源：${runs.map((run) => run.label).join('、')}`);
    if (anyExhausted) {
      noteParts.push('exhausted=true 只表示该来源的分页已抓完，不代表现实文献完整');
    }
    if (budgetReached) noteParts.push(`达到边数预算 maxEdges=${maxEdges}`);
    if (corrections > 0) {
      noteParts.push(`已纠正 ${corrections} 条方向相反的边（来源数据与 citing→cited 约定不一致）`);
    }
    noteParts.push(...notes);
    const note = noteParts.filter((part) => part.trim()).join('；');

    const provenance = createProvenance({
      provider: 'citations',
      fetchedAt: ctx.now(),
      sourceUrl: null,
      method: 'api',
      note,
    });
    const page: CitationGraphPage = {
      identity,
      direction,
      edges,
      coverage: runs.map((run) => run.coverage),
      provenance,
      budgetReached,
    };

    const degraded =
      incomplete || budgetReached || corrections > 0 || attempts.some((attempt) => attempt.status !== 'success');
    if (degraded) return partial(page, provenance, note || '结果不完整', attempts);
    return succeeded(page, provenance, attempts);
  }

  async function collectStatistics(
    identity: WorkIdentity,
    ctx: JobContext,
  ): Promise<ProviderResult<CitationStatisticsDetail>> {
    const settings = await readCitationSettings(deps.settings);
    if (!settings.enabled) {
      const result = notRequested<CitationStatisticsDetail>();
      result.note = '引用与被引字段已在设置中关闭，未发起请求';
      return result;
    }

    const notes: string[] = [];
    const attempts: ProviderAttempt[] = [];
    const details: CitationStatisticsSourceDetail[] = [];
    const perSource: CitationSourceCount[] = [];
    let firstError: ProviderError | null = null;
    let succeededCount = 0;

    for (const selection of settings.providers) {
      const provider = providerById.get(selection.id);
      if (!provider) {
        notes.push(`来源 ${selection.id} 在当前版本未实现，已忽略`);
        continue;
      }
      if (isAborted(ctx.signal)) return cancelled(attempts);
      if (deps.rateLimiter?.isBlocked(provider.id)) {
        const error = citationError('rate_limited', '该来源处于限流跳过状态，当前批次不再请求', provider.id);
        notes.push(`${provider.label} 处于限流跳过状态`);
        attempts.push({ provider: provider.id, status: 'failed', error, durationMs: null });
        details.push({
          provider: provider.id,
          label: provider.label,
          citingWorks: null,
          referencedWorks: null,
          sourceUrl: null,
          fetchedAt: ctx.now(),
          error,
        });
        if (!firstError) firstError = error;
        continue;
      }

      const credential = await resolveCredential(selection.credentialRef, provider.label, notes);
      const startedAt = Date.now();
      try {
        await waitForRate(provider.id, ctx);
        const counts = await callProvider(
          provider.id,
          () => provider.fetchCounts({ identity, signal: ctx.signal, credential }),
          ctx,
        );
        succeededCount += 1;
        const fetchedAt = ctx.now();
        attempts.push({
          provider: provider.id,
          status: 'success',
          error: null,
          durationMs: Date.now() - startedAt,
        });
        details.push({
          provider: provider.id,
          label: provider.label,
          citingWorks: counts.citingWorks,
          ...(counts.citingWorksByYear === undefined ? {} : { citingWorksByYear: counts.citingWorksByYear }),
          referencedWorks: counts.referencedWorks,
          sourceUrl: counts.sourceUrl ? stripUrlSecrets(counts.sourceUrl) : null,
          fetchedAt,
          error: null,
        });
        perSource.push({ provider: provider.id, count: counts.citingWorks, fetchedAt });
      } catch (error) {
        if (isAborted(ctx.signal)) return cancelled(attempts);
        const providerError = failureFrom(error, provider.id);
        if (providerError.code === 'rate_limited') {
          deps.rateLimiter?.block(provider.id, Date.now() + blockDurationMs);
          notes.push(`${provider.label} 命中限流（429），当前批次跳过该来源`);
        } else {
          notes.push(`${provider.label} 计数获取失败：${providerError.message}`);
        }
        attempts.push({
          provider: provider.id,
          status: 'failed',
          error: providerError,
          durationMs: Date.now() - startedAt,
        });
        details.push({
          provider: provider.id,
          label: provider.label,
          citingWorks: null,
          referencedWorks: null,
          sourceUrl: null,
          fetchedAt: ctx.now(),
          error: providerError,
        });
        if (!firstError) firstError = providerError;
      }
    }

    if (succeededCount === 0) {
      if (firstError) return failed(firstError, attempts);
      return notFound(attempts, notes.join('；') || '没有可用的引用来源');
    }

    // 顶层数字只取自首选来源，绝不跨来源相加；共同被引/文献耦合需要两跳数据，这里保持 null。
    // 首选 = 按设置顺序第一个给出被引数的来源；都缺被引数时退回第一个有任一计数的来源。
    const preferred =
      details.find((detail) => detail.error === null && detail.citingWorks !== null) ??
      details.find(
        (detail) => detail.error === null && (detail.citingWorks !== null || detail.referencedWorks !== null),
      ) ??
      null;
    const statistics: CitationStatistics = {
      work: identity,
      perSource,
      preferredSource: preferred?.provider ?? null,
      citingWorks: preferred?.citingWorks ?? null,
      referencedWorks: preferred?.referencedWorks ?? null,
      coCitations: null,
      sharedReferences: null,
    };
    const annual = details.find(detail => detail.error === null && detail.provider === 'openalex' && Array.isArray(detail.citingWorksByYear));
    if (annual) {
      const year = new Date(annual.fetchedAt).getUTCFullYear();
      statistics.annualCitations = { provider: annual.provider, fetchedAt: annual.fetchedAt, fromYear: year - 9, throughYear: year, counts: annual.citingWorksByYear!.filter(row=>row.year>=year-9&&row.year<=year) };
    }

    const note = [
      ...notes,
      'coCitations 与 sharedReferences 需要两跳数据，本方法不计算；不同来源计数不得相加',
    ]
      .filter((part) => part.trim())
      .join('；');
    const provenance = createProvenance({
      provider: 'citations',
      fetchedAt: ctx.now(),
      sourceUrl: null,
      method: 'api',
      note,
    });
    const detail: CitationStatisticsDetail = { work: identity, perSource: details, statistics };
    if (firstError) return partial(detail, provenance, note, attempts);
    return succeeded(detail, provenance, attempts);
  }

  function toStatisticsResult(
    result: ProviderResult<CitationStatisticsDetail>,
  ): ProviderResult<CitationStatistics> {
    const base = {
      status: result.status,
      error: result.error,
      attempts: result.attempts,
      note: result.note,
    };
    if (!result.value || !result.provenance) return { ...base, value: null, provenance: result.provenance };
    return { ...base, value: result.value.statistics, provenance: result.provenance };
  }

  return {
    fetchEdges,
    statistics: async (identity, ctx) => toStatisticsResult(await collectStatistics(identity, ctx)),
    statisticsDetail: collectStatistics,
    async oneHopCandidates(
      identity: WorkIdentity,
      budget: CitationBudget,
      ctx: JobContext,
    ): Promise<ProviderResult<WorkIdentity[]>> {
      const references = await fetchEdges(identity, 'references', budget, ctx);
      if (references.status === 'cancelled' || isAborted(ctx.signal)) {
        return cancelled(references.attempts);
      }
      const citations = await fetchEdges(identity, 'citations', budget, ctx);
      if (citations.status === 'cancelled') {
        return cancelled([...references.attempts, ...citations.attempts]);
      }
      const attempts = [...references.attempts, ...citations.attempts];
      const seedKey = workKey(identity);
      const candidates = new Map<string, WorkIdentity>();
      for (const edge of [...(references.value?.edges ?? []), ...(citations.value?.edges ?? [])]) {
        const other = seedKey !== null && workKey(edge.citingWork) === seedKey ? edge.citedWork : edge.citingWork;
        const key = workKey(other);
        if (!key || key === seedKey) continue;
        if (!candidates.has(key)) candidates.set(key, other);
      }
      const values = [...candidates.values()].slice(0, Math.max(0, Math.trunc(budget.maxEdges)));
      const notes = [references.note, citations.note].filter((note): note is string => Boolean(note));
      if (values.length === 0) {
        if (references.status === 'failed' && citations.status === 'failed') {
          const error = references.error ?? citations.error;
          if (error) return failed(error, attempts);
        }
        return notFound(attempts, notes.join('；') || '没有一跳候选');
      }
      const provenance = createProvenance({
        provider: 'citations',
        fetchedAt: ctx.now(),
        sourceUrl: null,
        method: 'api',
        note: notes.length ? notes.join('；') : null,
      });
      const degraded = references.status !== 'success' || citations.status !== 'success';
      if (degraded) {
        return partial(values, provenance, notes.join('；') || '一跳候选只覆盖部分方向或部分来源', attempts);
      }
      return succeeded(values, provenance, attempts);
    },
  };
}
