import { createJournalIdentity, type JournalIdentity } from '../contracts/identity.js';
import type { JobContext } from '../contracts/jobs.js';
import type { JournalMetric } from '../contracts/metrics.js';
import type { ProviderResult } from '../contracts/results.js';
import type { StoredMetricSet, WriteOutcome } from '../contracts/storage.js';
import { CONTRACTS_VERSION } from '../contracts/version.js';
import type { TopResolution, TopResolver } from '../modules/metrics/index.js';

/**
 * 名单改动后，把「Top」标识重新贴到已保存的期刊指标上。
 *
 * Top 标识是**存量数据**：`live-metrics.lookupJournal()` 在查询时把当时的名单判定写进
 * `metrics`（每个指标的 `topJournal` 加一条 `system:'other'` 的 Top 记录），条目列、
 * 补全窗口、推荐评分读的都是这份已保存的指标。
 *
 * 因此编辑 Top 名单后，如果不重新判定，从名单里删掉的期刊仍会带着旧的 TOP 标识，
 * 直到该期刊的指标被重新查询一遍。这里在保存名单后立刻按新名单重算一次并写回，
 * 只改变化过的期刊，不动其它缓存内容。
 */
export interface TopReapplySource {
  listRecords(kind?: 'metrics'): Promise<Array<{ key: string; payload: unknown }>>;
}

export interface TopReapplyOptions {
  /** 明确保存Top名单时传入；为尚无记录的期刊建立可持久化目录行。 */
  topTitles?:readonly string[];
  source: TopReapplySource;
  resolver: TopResolver;
  writeMetrics(metrics: StoredMetricSet, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  createContext: (jobId: string) => JobContext;
  logger?: { warn(message: string, detail?: Record<string, unknown>): void };
}

export interface TopReapplyOutcome {
  added:number;
  /** 实际写回的期刊数。 */
  updated: number;
  /** 扫描到的期刊指标记录数。 */
  total: number;
}

/** Top 记录是 `system:'other'` 的伪指标；判定为否时要把它去掉。 */
function isTopRecord(metric: JournalMetric): boolean {
  return metric.system === 'other' && metric.metricName === 'Top';
}

/** 按判定结果重算指标数组；没有变化时返回 null。 */
export function applyTopResolution(
  journal: JournalIdentity,
  metrics: readonly JournalMetric[],
  resolution: TopResolution,
): JournalMetric[] | null {
  const value = resolution.value;
  if (value === null) return null;
  const others = metrics.filter((metric) => !isTopRecord(metric));
  const changed =
    metrics.some((metric) => !isTopRecord(metric) && metric.topJournal !== value) ||
    metrics.some(metric=>isTopRecord(metric)&&metric.topJournal===true) !== value;
  if (!changed) return null;

  const updated = others.map((metric) => ({ ...metric, topJournal: value }));
  if (!value) return updated;

  const existing = metrics.find(isTopRecord);
  const topRecord: JournalMetric = existing
    ? { ...existing, topJournal: true }
    : {
        journal,
        system: 'other',
        metricName: 'Top',
        metricYear: null,
        publishedVersion: null,
        subject: null,
        value: null,
        quartile: null,
        topJournal: true,
        provenance: {
          provider: 'local-top-list',
          sourceUrl: null,
          fetchedAt: new Date(0).toISOString(),
          schemaVersion: CONTRACTS_VERSION,
          method: 'local-list',
          note: null,
        },
        matchEvidence: {
          matchedBy: journal.issn ? 'issn' : 'title',
          confidence: 1,
          matchedValue: journal.issn ?? journal.title,
        },
        uncertain: false,
      };
  return [...updated, topRecord];
}

export async function reapplyTopFlags(options: TopReapplyOptions): Promise<TopReapplyOutcome> {
  let records = await options.source.listRecords('metrics');
  let updated = 0,added=0;
  const ctx = options.createContext('top-list-reapply');
  if(options.topTitles?.length) {
    const normalize=(title:string)=>title.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
    const known=new Set<string>();
    for(const record of records) {
      const stored=record.payload as StoredMetricSet|null;
      const journal=stored?.journal??stored?.metrics?.[0]?.journal;
      if(journal)for(const title of [journal.title,...journal.aliases])if(title?.trim())known.add(normalize(title));
    }
    for(const raw of options.topTitles) {
      if(ctx.signal.aborted)throw Error('Top名单保存已停止');
      const title=raw.trim().replace(/\s+/g,' '),key=normalize(title);
      if(!key||known.has(key))continue;
      const journal=createJournalIdentity({title});
      const metrics=applyTopResolution(journal,[],options.resolver.resolve(journal));
      if(!metrics?.length)continue;
      const result=await options.writeMetrics({journalKey:title,journal,metrics:metrics.map(metric=>({...metric,provenance:{...metric.provenance,fetchedAt:ctx.now()}})),schemaVersion:CONTRACTS_VERSION},ctx);
      if(result.value?.status==='written'){added++;updated++;known.add(key);}
      else if(result.value?.status!=='skipped')throw Error(result.error?.message??result.value?.reason??`无法将期刊加入列表：${title}`);
    }
    if(added)records=await options.source.listRecords('metrics');
  }
  for (const record of records) {
    const stored = record.payload as StoredMetricSet | null;
    if (!stored || !Array.isArray(stored.metrics)) continue;
    const journal = stored.journal ?? stored.metrics[0]?.journal;
    if (!journal) continue;
    const next = applyTopResolution(journal, stored.metrics, options.resolver.resolve(journal));
    if (!next) continue;
    // storage按指标维度合并；用显式false覆盖旧Top，避免旧伪指标被合并回来。
    const oldTop=stored.metrics.find(isTopRecord);
    const persisted=!next.some(isTopRecord)&&oldTop?[...next,{...oldTop,topJournal:false}]:next;
    const result = await options.writeMetrics(
      {
        journalKey: stored.journalKey ?? record.key,
        journal,
        metrics: persisted,
        schemaVersion: stored.schemaVersion ?? CONTRACTS_VERSION,
      },
      ctx,
    );
    if (result.value?.status === 'written') updated += 1;
    else if (result.error) {
      options.logger?.warn('重算期刊 Top 标识失败', {
        journalKey: record.key,
        error: result.error.message,
      });
    }
  }
  return { added,updated, total: records.length };
}
