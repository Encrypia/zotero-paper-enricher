import {sleepWithSignal} from '../../core/cancellation.js';
import type { CitationBudget, CitationDirection, CitationResult } from '../../contracts/citations.js';
import { createCitationCoverage } from '../../contracts/citations.js';
import type { WorkIdentity } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { StoredCitationGraph } from '../../contracts/storage.js';
import { CONTRACTS_VERSION } from '../../contracts/version.js';
import { createProvenance } from '../../contracts/provenance.js';
import { cancelled, failed, notFound, notRequested, partial, succeeded, type ProviderAttempt } from '../../contracts/results.js';
import { failureFrom } from '../../core/failure.js';
import type { CitationServiceDependencies } from './deps.js';
import type { CitationProvider, CitationProviderEdgePage } from './types.js';
import { readCitationSettings } from './settings.js';
import { dedupeEdges, edgeRecordKey, enforceEdgeDirection, workKey } from './work-key.js';

interface Options {
  deps: CitationServiceDependencies;
  providers: ReadonlyMap<string, CitationProvider>;
  pageSize: number;
  credentials(ref: string | null, label: string, notes: string[]): Promise<string | null>;
  page(provider: CitationProvider, action: () => Promise<CitationProviderEdgePage>, ctx: JobContext): Promise<CitationProviderEdgePage>;
}

export function createResumableCitationFetcher(options: Options) {
  const active = new Map<string, Promise<CitationResult>>();
  /**
   * 本次任务里被停用的来源，以及**停用的原因**。
   *
   * 原因决定恢复方式：限流是临时的，下次补全还能接着抓，所以覆盖记录要留下
   * 可续抓的说明；Key 无效/403 这类拒绝不会自己变好，不算待续抓，避免每次补全
   * 都把它重抓一遍。
   */
  const denied = new WeakMap<AbortSignal, Map<string, 'transient' | 'permanent'>>();
  const markDenied=(ctx:JobContext,providerId:string,cause:'transient'|'permanent')=>{
    const sources=denied.get(ctx.signal)??new Map<string,'transient'|'permanent'>();
    sources.set(providerId,cause);
    denied.set(ctx.signal,sources);
  };
  const storage = options.deps.storage!;
  async function run(identity: WorkIdentity, direction: CitationDirection, budget: CitationBudget, ctx: JobContext): Promise<CitationResult> {
    const settings = await readCitationSettings(options.deps.settings);
    if (ctx.signal.aborted) return cancelled();
    if (!settings.enabled) return notRequested();
    const selections = settings.providers.flatMap(selection => {
      const provider = options.providers.get(selection.id);
      return provider?.supports(direction) ? [{provider,selection}] : [];
    });
    if (!selections.length) return notFound([], '没有启用支持该方向的引文来源');
    const maxEdges = Number.isFinite(budget.maxEdges) ? Math.max(0,Math.trunc(budget.maxEdges)) : Number.MAX_SAFE_INTEGER;
    // 本次最多翻几页：调用方给的和服务默认取更小者。
    const pageLimit = Math.min(
      budget.maxPagesPerProvider === undefined ? Number.POSITIVE_INFINITY : Math.max(1, Math.trunc(budget.maxPagesPerProvider)),
      options.deps.maxPagesPerProvider === undefined ? Number.POSITIVE_INFINITY : Math.max(1, Math.trunc(options.deps.maxPagesPerProvider)),
    );
    if (!maxEdges) return notFound([], '边数预算为0');
    const delta = Boolean(budget.persistOnly && storage.readCitationSummary && storage.appendCitationPage);
    const saved = delta ? await storage.readCitationSummary!(identity,direction,ctx) : await storage.readCitationGraph(identity,direction,ctx);
    if (ctx.signal.aborted) return cancelled();
    if (saved.status === 'failed') return failed(saved.error ?? failureFrom(new Error('断点读取失败，未覆盖旧数据'),'citations'));
    let baseCount = saved.value && 'edgeCount' in saved.value ? saved.value.edgeCount : 0;
    const graph: StoredCitationGraph = {identity,direction,edges:dedupeEdges(saved.value && 'edges' in saved.value ? saved.value.edges : []),counts:[...(saved.value?.counts ?? [])],coverage:(saved.value?.coverage ?? []).map(value=>({...value})),schemaVersion:CONTRACTS_VERSION};
    const edgeCount = () => baseCount + graph.edges.length;
    for (const {provider} of selections) if (!graph.coverage.some(value=>value.provider===provider.id)) graph.coverage.push(createCitationCoverage({provider:provider.id}));
    const keys = new Set(graph.edges.map(edgeRecordKey));
    const attempts: ProviderAttempt[] = [];
    const notes: string[] = [];
    let budgetReached = false;
    let lastCheckpoint = '';
    const checkpoint = async () => {
      if (delta) {
        const stamp = JSON.stringify([graph.coverage,graph.counts]);
        if (!graph.edges.length && stamp === lastCheckpoint) return;
        const result = await storage.appendCitationPage!(graph, {...ctx, signal:new AbortController().signal});
        if (!result.value) throw Error(result.error?.message ?? '分页保存失败');
        baseCount = result.value.edgeCount;
        graph.edges = [];
        for (const value of result.value.coverage) { const local = graph.coverage.find(c => c.provider === value.provider); if (local) Object.assign(local, value); }
        lastCheckpoint = JSON.stringify([graph.coverage,graph.counts]);
        return;
      }
      // 停止仅中断网络；已取得的页必须完成持久化，不能用已取消信号丢弃断点。
      const result = await storage.writeCitationGraph(graph,{...ctx,signal:new AbortController().signal},{checkpoint:true});
      if (!result.value || !['written','skipped'].includes(result.value.status)) throw new Error(result.error?.message ?? result.value?.reason ?? '断点保存失败');
    };
    for (const {provider,selection} of selections) {
      if (ctx.signal.aborted) break;
      const coverage = graph.coverage.find(value=>value.provider===provider.id)!;
      if (coverage.exhausted) continue;
      if (edgeCount() >= maxEdges) {budgetReached=true;break;}
      if (options.deps.rateLimiter?.isBlocked(provider.id)) {
        markDenied(ctx,provider.id,'transient');
        coverage.truncatedReason='来源处于限流等待，保留断点';
        await checkpoint();continue;
      }
      const deniedCause = denied.get(ctx.signal)?.get(provider.id);
      if(deniedCause){
        // 限流只是本轮停用，下次还能补；被拒绝（Key 无效/403）不会自己变好。
        coverage.truncatedReason = deniedCause==='transient'
          ? '来源本轮已限流停用，保留断点'
          : '来源本次任务已停用：access_denied，已保留断点';
        await checkpoint();continue;
      }
      const credential = await options.credentials(selection.credentialRef,provider.label,notes);
      const visited = new Set<string>();
      let resetExpired = false;
      let pages = 0;
      let resumeOffset = coverage.cursor === null ? 0 : coverage.fetched;
      /**
       * 进度里报「已导入 / 总数」。
       *
       * 总数取该来源自己报告的总量（老记录里可能已经有），导入数取这个方向已落盘的条数
       * （分页模式下 `graph.edges` 会清空，用 `edgeCount()` / `coverage.fetched`）。
       */
      const reportedTotal = () => graph.counts.find(value => value.provider === provider.id && value.count !== null)?.count ?? null;
      const progressText = () => {
        const imported = Math.max(edgeCount(), coverage.fetched);
        const total = reportedTotal();
        const amount = total === null ? `${imported} 条` : `${imported}/${total}`;
        return `${provider.label} 已保存 ${amount}`;
      };
      ctx.reportProgress({currentLabel:`${identity.title??identity.doi??'文献'} · ${direction==='references'?'参考文献':'被引文献'} · ${progressText()}`});
      while (!coverage.exhausted && edgeCount() < maxEdges && pages < pageLimit && !ctx.signal.aborted) {
        const cursor = coverage.cursor;
        const cursorKey = cursor ?? '<first>';
        if (visited.has(cursorKey)) {coverage.truncatedReason='来源返回循环游标，已保存进度并停止该来源';break;}
        visited.add(cursorKey);
        const limit = Math.min(options.pageSize,maxEdges-edgeCount());
        let page: CitationProviderEdgePage;
        try {
          page = await options.page(provider,()=>provider.fetchPage({identity,direction,cursor,resumeOffset,limit,signal:ctx.signal,credential,fetchedAt:ctx.now()}),ctx);
        } catch(error) {
          if (ctx.signal.aborted) break;
          const failure = failureFrom(error,provider.id);
          if (cursor !== null && failure.httpStatus===400 && !resetExpired) {
            resetExpired=true;coverage.cursor=null;coverage.fetched=0;resumeOffset=0;visited.clear();
            notes.push(`${provider.label}旧游标失效，从头去重续抓，保留已有数据`);
            await checkpoint();continue;
          }
          if (failure.code==='rate_limited') options.deps.rateLimiter?.block(provider.id,Date.now()+(options.deps.blockDurationMs??300000));
          if(failure.code==='access_denied'||failure.code==='rate_limited')markDenied(ctx,provider.id,failure.code==='rate_limited'?'transient':'permanent');
          coverage.truncatedReason=`来源暂未完成：${failure.code}${failure.httpStatus ? ` (${failure.httpStatus})` : ''}`;
          attempts.push({provider:provider.id,status:'failed',error:failure,durationMs:null});
          break;
        }
        if (ctx.signal.aborted) break;
        pages++;
        resumeOffset += page.edges.length;
        for (const raw of page.edges.slice(0,limit)) {
          const edge=enforceEdgeDirection(raw,identity,direction).edge;
          const key=edgeRecordKey(edge);
          if(keys.has(key))continue;
          keys.add(key);graph.edges.push(edge);coverage.fetched++;
        }
        const oversized=page.edges.length>limit;
        coverage.cursor=oversized ? cursor : page.nextCursor;
        coverage.exhausted=!oversized && (page.exhausted || page.nextCursor===null);
        coverage.truncatedReason=oversized ? '单页超过本次数量预算，保留本页游标' : page.truncatedReason;
        if (page.reportedCount !== null && page.reportedCount !== undefined && Number.isInteger(page.reportedCount) && page.reportedCount>=0 && !graph.counts.some(value=>value.provider===provider.id&&value.count!==null)) {
          graph.counts=graph.counts.filter(value=>value.provider!==provider.id);
          graph.counts.push({provider:provider.id,count:page.reportedCount,fetchedAt:ctx.now()});
        }
        // 页数据和该页之后的游标一起落盘，返回后才请求下一页。
        if (!coverage.exhausted && edgeCount()>=maxEdges) {budgetReached=true;coverage.truncatedReason??='达到本次关系数量预算，可继续抓取';}
        await checkpoint();
        ctx.reportProgress({currentLabel:`${identity.title??identity.doi??'文献'} · ${direction==='references'?'参考文献':'被引文献'} · ${progressText()}`});
        // Cached pages can resolve entirely through microtasks. A timer turn lets
        // scrolling, input and Stop run even when no network wait occurs.
        try { await sleepWithSignal(1,ctx.signal); } catch { break; }
        if (oversized || budgetReached) break;
        if (!coverage.exhausted && options.deps.maxPagesPerProvider !== undefined && pages>=options.deps.maxPagesPerProvider) {coverage.truncatedReason='达到调用方分页预算，可继续抓取';break;}
        if (!coverage.exhausted && pages>=pageLimit) {coverage.truncatedReason=`本次已翻 ${pages} 页，下次补全从游标继续`;break;}
      }
      if (ctx.signal.aborted) break; // 最后一页与游标已经成对保存，停止时不重复重写全图。
      await checkpoint();
      if (ctx.signal.aborted) break;
    }
    if (ctx.signal.aborted) return cancelled(attempts);
    const pending=selections.some(({provider})=>!graph.coverage.find(value=>value.provider===provider.id)?.exhausted);
    const note=[...notes,...selections.flatMap(({provider})=>{const c=graph.coverage.find(v=>v.provider===provider.id)!;return c.truncatedReason?[`${provider.label}：${c.truncatedReason}`]:[];}),'来源分页结束不代表现实文献完整'].join('；');
    const provenance=createProvenance({provider:'citations',fetchedAt:ctx.now(),method:'api+checkpoint',note});
    const sourcesPaused=selections.every(({provider})=>denied.get(ctx.signal)?.has(provider.id));
    const value={identity,direction,edges:graph.edges.slice(0,maxEdges),coverage:graph.coverage,provenance,budgetReached,sourcesPaused};
    const message=sourcesPaused ? `所有可用引文接口本次已停用，请隔一会再尝试抓取。断点已保存。${note}` : note;
    return pending||budgetReached||attempts.length||selections.some(({provider})=>graph.coverage.find(v=>v.provider===provider.id)?.truncatedReason) ? partial(value,provenance,message,attempts) : succeeded(value,provenance,attempts);
  }
  return async (identity:WorkIdentity,direction:CitationDirection,budget:CitationBudget,ctx:JobContext):Promise<CitationResult> => {
    const key=`${workKey(identity)??JSON.stringify(identity)}:${direction}`;
    if(ctx.signal.aborted)return cancelled();
    while(active.has(key)) {
      let wake: (()=>void) | undefined;
      await Promise.race([active.get(key)!.catch(()=>undefined),new Promise<void>(resolve=>{wake=resolve;ctx.signal.addEventListener('abort',resolve as ()=>void,{once:true});})]);
      if(wake)ctx.signal.removeEventListener('abort',wake);
      if(ctx.signal.aborted)return cancelled();
    }
    if(ctx.signal.aborted)return cancelled();
    const job=run(identity,direction,budget,ctx).catch((error):CitationResult=>failed(failureFrom(error,'citations-checkpoint')));
    active.set(key,job);
    try{return await job;}finally{if(active.get(key)===job)active.delete(key);}
  };
}
