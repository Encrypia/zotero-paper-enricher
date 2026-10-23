import type { AbstractCandidate } from '../contracts/abstract.js';
import type { CitationScanValue, FieldSelection, ScannedItem } from './types.js';
import type { FulltextCandidate } from '../contracts/fulltext.js';
import type { ItemRef, WorkIdentity } from '../contracts/identity.js';
import type { JournalMetric } from '../contracts/metrics.js';
import type { JobContext } from '../contracts/jobs.js';
import type { ProviderError } from '../contracts/errors.js';
import { toProviderError } from '../contracts/errors.js';
import type { ServiceMap } from '../contracts/services.js';
import { fromResult, itemLabel, notQueried } from './types.js';

/**
 * 缺口扫描：只读，不写库。
 *
 * 扫描阶段允许调用只读服务（身份、摘要候选、全文候选、引文统计、指标查询），
 * 但绝不调用 storage 的写入接口；写入全部留到“执行”阶段。
 * 扫描结果被“执行”复用，避免重复抓取。
 */
export interface ScanDeps {
  services: ServiceMap;
  /** 题名解析由接线层提供；缺省回退到条目键。 */
  resolveLabel?: (item: ItemRef) => string | null;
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
    year: null,
    journalTitle: null,
    identity: { ...notQueried<WorkIdentity>() },
    existingAbstract: null,
    abstract: { ...notQueried<AbstractCandidate>() },
    fulltext: { ...notQueried<FulltextCandidate>() },
    citations: { ...notQueried<CitationScanValue>() },
    metrics: { ...notQueried<JournalMetric[]>() },
  };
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
): Promise<ScannedItem['citations']> {
  const citing = await services.storage.readCitationGraph(identity, 'citations', ctx);
  const referenced = await services.storage.readCitationGraph(identity, 'references', ctx);
  const statistics = await services.citations.statistics(identity, ctx);
  const cachedCiting = citing.status === 'success' || citing.status === 'partial';
  const cachedReferenced = referenced.status === 'success' || referenced.status === 'partial';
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

async function scanMetrics(
  item: ItemRef,
  identity: WorkIdentity,
  ctx: JobContext,
  services: ServiceMap,
): Promise<ScannedItem['metrics']> {
  const journal = await services.identity.resolveJournal(item, ctx);
  if (!journal.value) {
    return { status: journal.status, value: null, error: journal.error, note: journal.note };
  }
  const years = identity.year === null ? [] : [identity.year];
  return fromResult(await services.metrics.lookupJournal(journal.value, years, ctx));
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
  };

  if (!identity) {
    scanned.abstract = { ...notQueried<AbstractCandidate>() };
    return scanned;
  }

  if (fields.abstract && !existingAbstract) {
    scanned.abstract = fromResult(await services.abstract.findAbstract(identity, ctx));
  }
  if (isAborted(ctx)) return scanned;

  if (fields.fulltext) {
    scanned.fulltext = fromResult(await services.fulltext.findFulltext(identity, ctx));
  }
  if (isAborted(ctx)) return scanned;

  if (fields.citations) {
    scanned.citations = await scanCitations(identity, ctx, services);
  }
  if (isAborted(ctx)) return scanned;

  if (fields.metrics) {
    scanned.metrics = await scanMetrics(item, identity, ctx, services);
  }
  return scanned;
}

/** 顺序扫描，每篇开始前检查取消信号；已取消时不启动新的抓取。 */
export async function scanItems(
  items: readonly ItemRef[],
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
      scannedItem = await scanOne(item, fields, ctx, deps);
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
