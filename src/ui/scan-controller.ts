import type { HeaderSelectionStore } from './header-selection.js';
import { SCAN_COLUMNS, columnEnabled, type ScanColumn, type ScanItemRoute } from './types.js';
import { selectedMetrics, selectedAffiliation } from './scan-columns.js';
import { CONTRACTS_VERSION } from '../contracts/version.js';
import { keywordTagOf, keywordTagsOf } from '../contracts/abstract.js';
import { citationOrderBlocked, type CitationDirection, type CitationBudget } from '../contracts/citations.js';
import type { WorkIdentity } from '../contracts/identity.js';
import { assessDoi, doiIssueOf, identityIssueReason } from '../contracts/identity.js';
import type { JobContext, JobProgress } from '../contracts/jobs.js';
import type { ItemRef } from '../contracts/identity.js';
import type { JobLogger } from '../contracts/logging.js';
import { createNullLogger } from '../contracts/logging.js';
import type { JournalMetric } from '../contracts/metrics.js';
import { createProvenance } from '../contracts/provenance.js';
import type { ServiceMap } from '../contracts/services.js';
import type { AbstractWriteRequest, StoredCitationGraph, WriteOutcome } from '../contracts/storage.js';
import { citationRecord } from '../contracts/storage.js';
import { mergeJournalMetrics, missingJournalSystems } from '../contracts/journal-cache.js';
import { scanItems, scanLocalItems } from './scan.js';
import { missingInformation } from './scan-needs.js';
import {
  canFill,
  canRetry,
  canRun,
  canScan,
  capabilities,
  createScanState,
  reduceScan,
  type RunItemOutcome,
  type RunSummary,
  type ScanAction,
  type ScanWindowState,
} from './scan-state.js';
import {
  createFieldSelection,
  createScopeSelection,
  itemKeyOf,
  SCAN_FIELD_LABELS,
  type FieldSelection,
  type ScanField,
  type ScannedItem,
  type ScopeSelection,
} from './types.js';
import { planWrites, type PlannedWrite } from './write-plan.js';
import { sanitizeForUser } from './messages.js';

/**
 * 补全窗口控制器：扫描 → 预览 → 执行 → 取消 → 重试。
 *
 * 约束：
 * - 只通过 ServiceMap 调用服务，不直接联网、不直接写库；
 * - 取消后不再发起任何写入；
 * - 重试只处理失败或未执行的条目。
 */
export interface ScanControllerOptions {
  fetchCitationEdges?:ServiceMap['citations']['fetchEdges'];
  orderReferenceList?:ServiceMap['citations']['fetchEdges'];
  sortReferences?:(item:ItemRef,ctx:JobContext,direction?:CitationDirection,sorting?:boolean)=>Promise<{ok:boolean;message:string}>;
  editAffiliations?:(item:ItemRef,kind:'country'|'institution',ctx:JobContext)=>Promise<{ok:boolean;message:string}>;
  editJournals?:(item:ItemRef,identity:WorkIdentity|null,ctx:JobContext)=>Promise<{ok:boolean;message:string}>;
  readPdfVerified?:(item:ItemRef)=>Promise<boolean>;
  readPdfIssue?:(item:ItemRef)=>Promise<import('./types.js').PdfIdentityIssue|null>;
  resolvePdfIssue?:(item:ItemRef,ctx:JobContext)=>Promise<{ok:boolean;message:string;createdItems?:ItemRef[]}>;
  importLocalPdf?:(item:ItemRef,signal:AbortSignal)=>Promise<{ok:boolean;message:string}>;
  verifyPdf?:(item:ItemRef,ctx:JobContext)=>Promise<{ok:boolean;message:string;hasPdf:boolean;pending?:boolean;createdItems?:ItemRef[]}>;
  /** 重读条目的本地事实；`tags` 用于刷新关键词列（写标签后文案以库里为准）。 */
  refreshLocalFacts?: (item:ItemRef)=>Promise<{hasFulltext:boolean;fulltextPages?:number|null;hasPdfRecord?:boolean;damagedPdfCount?:number;damagedPdfNames?:string[];doi?:string|null;title?:string|null;tags?:Array<{tag:string}>}>;
  /** 「全来源无记录」DOI 负缓存；补全前跳过并允许手动清除。 */
  doiCache?: import('./doi-cache.js').DoiNegativeCacheLike;
  headerSelections?: HeaderSelectionStore;
  supportsItem?: (item: ItemRef) => Promise<boolean>;
  services: ServiceMap;
  label?: (item: ItemRef) => string;
  now?: () => string;
  logger?: JobLogger;
  initialScope?: ScopeSelection;
  initialFields?: FieldSelection;
  /** 打开窗口时收集的本地事实（`libraryId/itemKey` → 是否有全文）。 */
  localFacts?: Record<string, {
    hasFulltext: boolean;
    fulltextPages?:number|null;
    unsupportedReason?: string | null;
    journalTitle?: string | null;
    /** 条目已有的关键词标签（已去掉 `pe/kw:` 前缀）。 */
    keywordTags?: string[];
    /** 条目 DOI 与题名（补全前识别示例/测试 DOI）。 */
    doi?: string | null;
    title?: string | null;
    /** 中文期刊/学位论文路线与说明。 */
    route?: ScanItemRoute | null;
    routeHint?: string | null;
    /** 中文库检索地址（已按学校代理包装）。 */
    cnSearch?: readonly { label: string; url: string }[];
  }>;
  /** 本地期刊信息目录：命中缓存就不再查指标接口。 */
  journalCache?: { freshMetrics(journalKey: string): Promise<JournalMetric[] | null> };
  /** 停止看门狗时限（毫秒）；测试可调小，缺省 15 秒。 */
  cancelWatchdogMs?: number;
  /** 测试注入；缺省用内部实现。 */
  createContext?: (
    jobId: string,
    signal: AbortSignal,
    onProgress: (update: Partial<JobProgress>) => void,
  ) => JobContext;
}

export interface ScanController {
  sortReferences(item:ItemRef,direction?:CitationDirection,sorting?:boolean):Promise<{ok:boolean;message:string}>;
  editAffiliations(item:ItemRef,kind:'country'|'institution'):Promise<{ok:boolean;message:string}>;
  /** 打开期刊二级窗口：可搜索库内期刊，分区与 IF 只读。 */
  editJournals(item:ItemRef):Promise<{ok:boolean;message:string}>;
  resolvePdfIssue(item:ItemRef):Promise<{ok:boolean;message:string;createdItems?:ItemRef[]}>;
  importLocalPdf(item:ItemRef):Promise<{ok:boolean;message:string}>;
  refreshFulltext(item:ItemRef,message:string):Promise<void>;
  readonly state: ScanWindowState;
  readonly currentJobId: string | null;
  subscribe(listener: (state: ScanWindowState) => void): () => void;
  setScope(scope: ScopeSelection): void;
  toggleField(field: ScanField, enabled: boolean): void;
  toggleColumn(column: ScanColumn, enabled: boolean): void;
  /** 恢复默认字段选择（界面顶部的“恢复默认”）。 */
  resetOptions(): void;
  confirmReview(key: string): void;
  /** 只读载入本地已有状态（不联网、不写入），打开窗口时调用。 */
  refreshLocal(): Promise<ScanWindowState>;
  /** 一键补充缺失：查询缺口 → 自动写入 → 重新载入本地状态。 */
  fillGaps(): Promise<ScanWindowState>;
  scan(): Promise<ScanWindowState>;
  run(): Promise<ScanWindowState>;
  cancel(): void;
  retry(): Promise<ScanWindowState>;
  /** 手动粘贴摘要并写入 abstractNote（用户从 DOI 页面复制的内容）。 */
  manualAbstract(input: ManualAbstractInput): Promise<ManualAbstractOutcome>;
  /** 清除「全来源无记录」DOI 负缓存，返回清除条数。 */
  clearDoiCache(): number;
  /** 当前负缓存条目数（界面按钮提示用）。 */
  doiCacheSize(): number;
  dispose(): void;
}

export interface ManualAbstractInput {
  item: ItemRef;
  text: string;
  /** 用户复制摘要的来源页面（一般是 doi.org 链接）；没有 DOI 时为 null。 */
  sourceUrl: string | null;
  /**
   * 打开编辑区时条目里的摘要。
   *
   * 保存前用它判断「这期间摘要有没有被别处改过」：一致才写，不一致就只刷新列表，
   * 避免把用户没看到的自动抓取结果覆盖掉。缺省按「打开时没有摘要」处理。
   */
  expectedCurrentValue?: string | null;
}

export interface ManualAbstractOutcome {
  ok: boolean;
  message: string;
}

/** 手动摘要的长度范围：短于此多半是没复制全，长于此基本是整页 HTML。 */
export const MANUAL_ABSTRACT_MIN = 1;
export const MANUAL_ABSTRACT_MAX = 20000;

/**
 * 手动摘要的校验（纯函数，便于测试）。
 * 返回 null 表示通过，否则是给用户看的原因。
 *
 * 已有摘要也可以改：覆盖与否由调用方按 `expectedCurrentValue` 判断并发冲突。
 */
export function validateManualAbstract(text: string): string | null {
  const value = text.replace(/\r\n?/g, '\n').trim();
  if (value.length < MANUAL_ABSTRACT_MIN || value.length > MANUAL_ABSTRACT_MAX) {
    return `请只粘贴摘要正文（${MANUAL_ABSTRACT_MIN}–${MANUAL_ABSTRACT_MAX} 字符，当前 ${value.length}）`;
  }
  if (/<(?:html|body|script)\b/i.test(value)) return '请粘贴摘要正文，不要粘贴网页代码';
  return null;
}

/**
 * 补全的引文预算。
 *
 * 只保留进度、不把整份关系图传回界面；每来源每次最多翻 5 页——补全要求「每篇都往前走一步」，
 * 而不是让一篇高被引文献（上千条参考文献）把整轮跑完。游标已落盘，下次补全接着抓。
 */
const CITATION_BUDGET: CitationBudget = { depth: 1, maxEdges: Number.MAX_SAFE_INTEGER, persistOnly: true, maxPagesPerProvider: 5 };
/** 按原文编号排序要看到完整的参考文献列表，不能被分页预算截断。 */
const CITATION_ORDER_BUDGET: CitationBudget = { depth: 1, maxEdges: Number.MAX_SAFE_INTEGER, persistOnly: true };

function tallyWrites(writes: { status: string }[]): { written: number; skipped: number; failed: number } {
  let written = 0;
  let skipped = 0;
  let failed = 0;
  for (const write of writes) {
    if (write.status === 'written') written += 1;
    else if (write.status === 'skipped' || write.status === 'conflict') skipped += 1;
    else if (write.status === 'failed' || write.status === 'denied') failed += 1;
  }
  return { written, skipped, failed };
}

function summarize(
  outcomes: RunItemOutcome[],
  pending: number,
  cancelledCount: number,
  alreadyComplete = 0,
): RunSummary {
  const totals = tallyWrites(outcomes.flatMap((outcome) => outcome.writes));
  const citationsPending = outcomes.filter((outcome) => outcome.citationPending).length;
  // 「引文仍未抓完、本轮只落了断点」的写入不是跳过，而是下次继续；单列出来避免用户以为被忽略。
  const pendingCitationWrites = outcomes
    .filter((outcome) => outcome.citationPending)
    .flatMap((outcome) => outcome.writes)
    .filter((write) => write.kind === 'citations' && write.status === 'skipped').length;
  return {
    total: outcomes.length,
    written: totals.written,
    skipped: Math.max(0, totals.skipped - pendingCitationWrites) + alreadyComplete,
    failed: totals.failed + outcomes.filter(outcome => outcome.status === 'failed' && !outcome.writes.some(write => write.status === 'failed' || write.status === 'denied')).length,
    cancelledCount,
    pending,
    invalidDoi: outcomes.filter(outcome => outcome.invalidDoi).length,
    citationsPending,
    items: outcomes,
  };
}

/**
 * 所有已尝试的元数据字段是否都以「无记录/404」结束。
 * 仅用于决定是否写入 DOI 负缓存：任一字段有值、或被取消/取消类状态都不算。
 */
function looksAllSourcesNotFound(row: ScannedItem | null): boolean {
  if (!row) return false;
  const states = [row.abstract, row.keywords, row.citations, row.metrics, row.affiliation]
    .filter(Boolean) as Array<{ status: string; value?: unknown; error?: { httpStatus?: number | null; code?: string } | null }>;
  const attempted = states.filter(state => state.status !== 'not_requested');
  if (!attempted.length) return false;
  const has404 = attempted.some(state => state.status === 'failed' && (state.error?.httpStatus === 404 || state.error?.code === 'not_found'));
  if (!has404) return false;
  return attempted.every(state => state.status === 'failed' || state.status === 'not_found');
}

/**
 * 判断跳过原因是否只是"没有变化"。
 *
 * 「期刊缓存未变化」「内容相同」这类原因只说明没必要写入，显示在字段下面会让
 * 用户以为补全失败；真正的跳过原因（少于最低字符、未确认、保留手动编辑）仍要显示。
 */
export function isQuietSkipReason(reason: string): boolean {
  const text = reason.trim();
  if (!text) return true;
  // 带问题信号的一律照常显示，避免把失败信息误当成"没有变化"藏起来。
  if (/失败|错误|无法|不可用|未配置|拒绝|超出|少于|不足/.test(text)) return false;
  return /未变化$|内容相同|相同，?无需写入|无需重复写入|相同.{0,8}已存在|期刊缓存|标签已存在/.test(text);
}

/**
 * 「被引 / 参考文献」列只显示数字：各来源的限流、覆盖、报告总量属于"来源"层面的过程信息，
 * 写在列里只是噪声。用户明确要求这两列不再显示来源，所以这类说明一律不落到字段提示上；
 * 真正的配置或请求失败原因（未配置引文来源、请求失败…）仍然显示，便于判断为什么是「无」。
 */
const CITATION_SOURCE_CHATTER = /限流|跳过该来源|报告总量|本次仅取|覆盖|来源\s|\{?来源\}|处于[^，。]*状态/;

/** 摘要列的「没找到」说明：单元格已经显示「无」并有「粘贴」入口，再写一句只是噪声。 */
const ABSTRACT_MISS_CHATTER = /^(?:未找到原文摘要|没有找到原文摘要)/;

export function fieldMessageFor(field: ScanField, reason: string | null | undefined): string | null {
  const text = (reason ?? '').trim();
  if (!text) return null;
  if (field === 'citations' && CITATION_SOURCE_CHATTER.test(text)) return null;
  if (field === 'abstract' && ABSTRACT_MISS_CHATTER.test(text)) return null;
  return text;
}

export function createScanController(options: ScanControllerOptions): ScanController {
  const createdPdfTitles=new Map<string,string>();
  const labelOf=(item:ItemRef)=>createdPdfTitles.get(itemKeyOf(item))??options.label?.(item)??null;
  let state = createScanState({
    scope: createScopeSelection(options.initialScope),
    fields: createFieldSelection(options.initialFields ?? options.headerSelections?.readScan()),
  });
  const listeners = new Set<(state: ScanWindowState) => void>();
  const logger = options.logger ?? createNullLogger();
  const now = options.now ?? (() => new Date().toISOString());
  let controller: AbortController | null = null;
  let currentJobId: string | null = null;
  let jobCounter = 0;
  let disposed = false;
  /** 取消看门狗：见 cancel()。 */
  let cancelWatchdog: ReturnType<typeof setTimeout> | null = null;
  const pausedCitationDirections = new Set<CitationDirection>();
  const citationPauseNotice = '所有可用引文接口本次已停用，请隔一会再尝试抓取。已抓取的数据和断点已保存。';
  const allCitationsPaused = () => (['references','citations'] as const).filter(direction=>columnEnabled(state.fields,direction==='references'?'referenced':'citing')).every(direction=>pausedCitationDirections.has(direction));

  /**
   * 本次运行里已经取到的期刊指标。
   *
   * 同刊的多篇文献必须只查询一次；持久化是异步的，第二篇读期刊目录时可能还看不到
   * 第一篇刚写入的指标，所以这里按期刊键留一份运行内副本，先查它再查目录。
   */
  const metricsSeenThisRun = new Map<string, JournalMetric[]>();
  const journalKeyOfRow = (row: ScannedItem | null | undefined): string | null => {
    const journal = row?.identity.value?.journal;
    return journal?.issn ?? journal?.issnL ?? journal?.title ?? null;
  };
  const rememberMetrics = (row: ScannedItem | null | undefined): void => {
    const key = journalKeyOfRow(row);
    const metrics = row?.stored.metrics ?? [];
    if (!key || !metrics.length) return;
    metricsSeenThisRun.set(key, mergeJournalMetrics(metricsSeenThisRun.get(key) ?? [], metrics));
  };
  const journalCacheForRun = {
    async freshMetrics(journalKey: string): Promise<JournalMetric[] | null> {
      const seen = metricsSeenThisRun.get(journalKey) ?? [];
      let stored: JournalMetric[] | null = null;
      if (options.journalCache) {
        try {
          stored = await options.journalCache.freshMetrics(journalKey);
        } catch {
          stored = null;
        }
      }
      if (!seen.length) return stored;
      return mergeJournalMetrics(stored ?? [], seen);
    },
  };

  /**
   * 停止看门狗。
   *
   * 取消依赖底层 await 响应 abort；只要有一处不响应（历史问题：PDF 校验、全文刷新），
   * 相位就会永远停在 cancelling，而 cancelling 下所有按钮都禁用 → 界面死锁。
   * 超时后恢复为 failed 并明确告知“后台可能仍会写入”，用户至少能刷新/重试。
   */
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
      if (state.phase !== 'cancelling') return;
      logger.warn('停止任务超时，界面已恢复', { timeoutMs: CANCEL_WATCHDOG_MS, jobId: currentJobId });
      controller?.abort();
      currentJobId = null;
      controller = null;
      dispatch({
        type: 'run_failed',
        message: `停止超时：任务未在 ${Math.round(CANCEL_WATCHDOG_MS / 1000)} 秒内响应，界面已恢复；后台可能仍会结束并写入，请稍后刷新确认。`,
      });
    }, CANCEL_WATCHDOG_MS);
    (cancelWatchdog as unknown as { unref?: () => void }).unref?.();
  };

  const notify = (): void => {
    for (const listener of [...listeners]) listener(state);
  };

  const dispatch = (action: ScanAction): void => {
    const next = reduceScan(state, action);
    if (next === state) return;
    state = next;
    // 离开“正在停止”即视为取消流程结束，撤掉看门狗。
    if (state.phase !== 'cancelling') clearCancelWatchdog();
    if (action.type === 'field_toggled' || action.type === 'options_reset') options.headerSelections?.writeScan(state.fields);
    notify();
  };

  const makeContext = (jobId: string, signal: AbortSignal): JobContext => {
    const onProgress = (update: Partial<JobProgress>): void => {
      if (state.phase === 'scanning') dispatch({ type: 'scan_progress', progress: update });
      else if (state.phase === 'running' || state.phase === 'cancelling') {
        dispatch({ type: 'run_progress', progress: update });
      }
    };
    if (options.createContext) {
      const provided=options.createContext(jobId,signal,()=>undefined);
      return {...provided,signal,reportProgress:update=>{provided.reportProgress(update);onProgress(update)}};
    }
    return { jobId, signal, logger, now, reportProgress: onProgress };
  };

  async function executeAbstract(scanned: ScannedItem, ctx: JobContext): Promise<WriteOutcome | 'cancelled'> {
    const candidate = scanned.abstract.value;
    if (!candidate) {
      return {
        status: 'skipped',
        writtenFields: [],
        reason: '候选摘要已失效',
        conflictPreview: null,
        undoToken: null,
      };
    }
    const request: AbstractWriteRequest = {
      item: scanned.item,
      expectedCurrentValue: scanned.existingAbstract,
      text: candidate.text,
      provenance: candidate.provenance,
      userConfirmed: true,
    };
    if (ctx.signal.aborted) return 'cancelled';
    const result = await options.services.storage.writeAbstract(request, ctx);
    if (!result.value) {
      return {
        status: 'failed',
        writtenFields: [],
        reason: result.error?.message ?? '摘要写入没有返回结果',
        conflictPreview: null,
        undoToken: null,
      };
    }
    return result.value;
  }

  /** 关键词写库：只加 `kw:` 标签，由 storage 统一拼 `pe/` 前缀并不动用户已有标签。 */
  async function executeKeywords(scanned: ScannedItem, ctx: JobContext): Promise<WriteOutcome | 'cancelled'> {
    const keywords = scanned.keywords.value?.keywords ?? [];
    if (!keywords.length) {
      return { status: 'skipped', writtenFields: [], reason: '没有可写入的作者关键词', conflictPreview: null, undoToken: null };
    }
    if (ctx.signal.aborted) return 'cancelled';
    // 必须给完整标签名（`pe/kw:…`）：storage 会校验 `pe/` 命名空间，裸 `kw:` 会被整批拒绝。
    const result = await options.services.storage.writeTags(scanned.item, keywords.map(keywordTagOf), ctx);
    if (!result.value) {
      return { status: 'failed', writtenFields: [], reason: result.error?.message ?? '关键词写入没有返回结果', conflictPreview: null, undoToken: null };
    }
    return result.value;
  }

  async function executeCitations(
    scanned: ScannedItem,
    ctx: JobContext,
    fields: FieldSelection = state.fields,
  ): Promise<{ outcome: WriteOutcome | 'cancelled'; used: number }> {
    const identity = scanned.identity.value;
    if (!identity) {
      return {
        outcome: {
          status: 'skipped',
          writtenFields: [],
          reason: '缺少可用的文献身份，未抓取引文',
          conflictPreview: null,
          undoToken: null,
        },
        used: 0,
      };
    }
    if(columnEnabled(fields,'referenceOrder')&&!columnEnabled(fields,'referenced')&&!columnEnabled(fields,'citing')){
      const summary=(await options.services.storage.readCitationSummary?.(identity,'references',ctx))?.value;
      const pending=summary?.pending??scanned.stored.citationPending?.referenced;
      const blocked=citationOrderBlocked(Boolean(pending),summary?.coverage??[]);
      if(blocked||(summary?.count??scanned.stored.citationCounts.referenced)===null)return{outcome:{status:'skipped',writtenFields:[],reason:'参考文献尚未补齐，请先勾选文献继续抓取',conflictPreview:null,undoToken:null},used:0};
      if(!options.orderReferenceList)return{outcome:{status:'failed',writtenFields:[],reason:'参考文献排序通道未接入',conflictPreview:null,undoToken:null},used:0};
      const result=await options.orderReferenceList(identity,'references',CITATION_ORDER_BUDGET,ctx);
      if(ctx.signal.aborted)return{outcome:'cancelled',used:1};
      return{outcome:{status:result.value?'written':'failed',writtenFields:[],reason:result.note??result.error?.message??null,conflictPreview:null,undoToken:null},used:1};
    }
    const statistics = scanned.citations.value?.statistics;
    const directions: CitationDirection[] = (['references', 'citations'] as const).filter(direction => direction === 'references'
      ? columnEnabled(fields, 'referenced') && (scanned.stored.citationCounts.referenced === null || scanned.stored.citationPending?.referenced) : columnEnabled(fields, 'citing') && (scanned.stored.citationCounts.citing === null || scanned.stored.citationPending?.citing));
    /**
     * 参考文献总数已知、但原文编号没确认：还要读一次本地 PDF 排序（来源抓完 ≠ 排序完成）。
     * 「参考文献」列和「排序」列任一勾选都算，因为用户看的就是那一列的黄/绿方块。
     */
    const orderPending = (columnEnabled(fields, 'referenced') || columnEnabled(fields, 'referenceOrder'))
      && Boolean(scanned.localFulltext)
      && (scanned.stored.citationCounts.referenced ?? 0) > 0
      && scanned.stored.referenceOrderConfirmed === false;
    if (!directions.length && !orderPending) {
      // 没有要做的事：明确「已跳过」，不能走下面的 last='cancelled' 兜底——
      // 那会把原因说成「计数已由其他任务补齐」，也无法解释这篇明明还带着「+」。
      const pendingSomewhere = scanned.stored.citationPending?.referenced || scanned.stored.citationPending?.citing;
      return { outcome: { status: 'skipped', writtenFields: [], reason: pendingSomewhere ? '未勾选该方向对应的列，本次不抓这个方向' : '所选方向的引文来源已抓完，无需重复抓取', conflictPreview: null, undoToken: null }, used: 0 };
    }
    if (!directions.length && orderPending) {
      // 只剩「按原文编号排序」这一步。
      if (!options.orderReferenceList) return { outcome: { status: 'failed', writtenFields: [], reason: '参考文献排序通道未接入', conflictPreview: null, undoToken: null }, used: 0 };
      const result = await options.orderReferenceList(identity, 'references', CITATION_ORDER_BUDGET, ctx);
      if (ctx.signal.aborted) return { outcome: 'cancelled', used: 1 };
      return { outcome: { status: result.value ? 'written' : 'failed', writtenFields: [], reason: result.note ?? result.error?.message ?? null, conflictPreview: null, undoToken: null }, used: 1 };
    }
    let last: WriteOutcome | 'cancelled' = 'cancelled';
    let failure: WriteOutcome | null = null;
    let used = 0;
    for (const direction of directions) {
      if (ctx.signal.aborted) return { outcome: 'cancelled', used };
      if (options.services.storage.readCitationSummary && options.services.storage.appendCitationPage) {
        const summary = await options.services.storage.readCitationSummary(identity,direction,ctx);
        if (summary.status === 'failed') throw Error(summary.error?.message ?? '引文摘要读取失败');
        if (summary.value?.count !== null && summary.value?.count !== undefined && !summary.value.pending) continue;
        const count = direction === 'references' ? statistics?.referencedWorks : statistics?.citingWorks;
        if (summary.value?.count == null && count != null && statistics?.preferredSource) {
          const savedCount = await options.services.storage.appendCitationPage({identity,direction,edges:[],counts:[{provider:statistics.preferredSource,count,fetchedAt:ctx.now()}],coverage:summary.value?.coverage ?? [],schemaVersion:CONTRACTS_VERSION},ctx);
          if (!savedCount.value) throw Error(savedCount.error?.message ?? '引文次数保存失败');
          used++;
          if (count === 0) { last = {status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null}; continue; }
        }
        const fetched = await (options.fetchCitationEdges??options.services.citations.fetchEdges)(identity,direction,CITATION_BUDGET,ctx);
        used++;
        if (ctx.signal.aborted) return {outcome:'cancelled',used};
        if (!fetched.value) { failure={status:'failed',writtenFields:[],reason:fetched.error?.message ?? fetched.note ?? '引文抓取未完成',conflictPreview:null,undoToken:null}; continue; }
        if (fetched.value.sourcesPaused) {
          /**
           * 这个方向的**所有**来源本次都被停用：这一趟确实一页都没拿到。
           * 记成跳过要带明确原因（不是「已抓完」），并且带 + 的条目会在汇总里
           * 单列为「引文待续抓」，不混进跳过数。
           */
          pausedCitationDirections.add(direction);
          last={status:'skipped',writtenFields:[],reason:'引文接口本次全部停用，这一篇的「+」还没补齐；稍后再点补全会从断点继续',conflictPreview:null,undoToken:null};
          continue;
        }
        if (fetched.value.provenance.method !== 'api+checkpoint') {
          const result = await options.services.storage.appendCitationPage({identity,direction,edges:fetched.value.edges,coverage:fetched.value.coverage,counts:summary.value?.counts ?? [],schemaVersion:CONTRACTS_VERSION},ctx);
          if (!result.value) throw Error(result.error?.message ?? '引文分页写入失败');
        }
        last={status:'written',writtenFields:[],reason:fetched.note?.startsWith('参考文献排序：') ? fetched.note : null,conflictPreview:null,undoToken:null};
        continue;
      }
      const saved = await options.services.storage.readCitationGraph(identity, direction, ctx);
      if (saved.status === 'failed') {
        failure = { status: 'failed', writtenFields: [], reason: saved.error?.message ?? '已有引文读取失败，未覆盖', conflictPreview: null, undoToken: null };
        continue;
      }
      const existing = saved.value;
      if (existing && citationRecord(existing).count !== null && !(direction==='references'?scanned.stored.citationPending?.referenced:scanned.stored.citationPending?.citing)) continue;
      // 只比较进度摘要；整个关系图动辄数 MB，不能为了界面计数序列化两遍。
      const fingerprint = (value: StoredCitationGraph) => JSON.stringify([value.edges.length, value.coverage, value.counts]);
      const beforeGraph = existing ? fingerprint(existing) : '';
      const count = direction === 'references' ? statistics?.referencedWorks : statistics?.citingWorks;
      const knownCount = (!existing || citationRecord(existing).count===null) && Boolean(statistics?.preferredSource) && count !== null && count !== undefined;
      const graph: StoredCitationGraph = {
        identity,
        direction,
        edges: existing?.edges ?? [],
        counts: knownCount ? [{ provider: statistics!.preferredSource!, count: count!, fetchedAt: ctx.now() }] : existing?.counts ?? [],
        coverage: existing?.coverage ?? [],
        schemaVersion: CONTRACTS_VERSION,
      };
      // 计数先独立保存；空关系、关系来源失败或慢请求均不应丢失明确的零/总数。
      if (ctx.signal.aborted) return { outcome: 'cancelled', used };
      if (knownCount) {
        const written = await options.services.storage.writeCitationGraph(graph, ctx);
        used++;
        last = written.value ?? { status: 'failed', writtenFields: [], reason: written.error?.message ?? '计数写入没有返回结果', conflictPreview: null, undoToken: null };
        if (!['written','skipped'].includes(last.status)) { failure = last; continue; }
        if (count === 0) continue;
      }
      let page;
      try { page = await (options.fetchCitationEdges??options.services.citations.fetchEdges)(identity, direction, CITATION_BUDGET, ctx); }
      catch (error) {
        if (ctx.signal.aborted) return { outcome: 'cancelled', used };
        page = { value: null, note: sanitizeForUser(String(error)), error: null };
      }
      used++;
      if (ctx.signal.aborted) return { outcome: 'cancelled', used };
      if (!page.value) {
        const reason = page.error?.message ?? page.note ?? '未取到引文关系';
        if (knownCount && last !== 'cancelled') last = { ...last, reason: `计数已保存；引用关系未更新：${reason}` };
        else failure = { status: 'failed', writtenFields: [], reason, conflictPreview: null, undoToken: null };
        continue;
      }
      if(page.value.sourcesPaused)pausedCitationDirections.add(direction);
      // 服务已逐页保存断点；回读后合并，避免旧快照覆盖新计数或游标。
      const current = await options.services.storage.readCitationGraph(identity,direction,ctx);
      if(current.status==='failed') throw new Error(current.error?.message??'断点回读失败');
      if(current.value){graph.edges=current.value.edges;graph.coverage=current.value.coverage;graph.counts=current.value.counts;}
      const edgeKey = (edge: StoredCitationGraph['edges'][number]) => JSON.stringify([edge.citingWork.doi ?? edge.citingWork.openAlexId ?? edge.citingWork.semanticScholarId ?? edge.citingWork.title, edge.citedWork.doi ?? edge.citedWork.openAlexId ?? edge.citedWork.semanticScholarId ?? edge.citedWork.title, edge.provenance.provider, edge.unresolvedLabel]);
      const keys = new Set<string>();
      let processed = 0;
      const yieldIfNeeded = async () => {
        if (++processed % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (ctx.signal.aborted) throw Error('引文处理已停止');
      };
      for (const edge of graph.edges) { keys.add(edgeKey(edge)); await yieldIfNeeded(); }
      const merged = [...graph.edges];
      for (const edge of page.value.edges) {
        const key = edgeKey(edge);
        if (!keys.has(key)) { keys.add(key); merged.push(edge); }
        await yieldIfNeeded();
      }
      graph.edges = merged;
      const coverage = new Map(graph.coverage.map(value => [value.provider, value]));
      for (const value of page.value.coverage) {
        const before = coverage.get(value.provider);
        if (!before || value.exhausted || value.fetched >= before.fetched) coverage.set(value.provider, value);
      }
      graph.coverage = [...coverage.values()];
      const written = await options.services.storage.writeCitationGraph(graph, ctx);
      used++;
      let outcome = written.value ?? { status: 'failed' as const, writtenFields: [], reason: written.error?.message ?? '引文关系写入失败', conflictPreview: null, undoToken: null };
      // 断点续抓时写入常被判为「未变化」，但内容确实变了：仍计入已写入，只是不再额外提示。
      if(outcome.status==='skipped' && beforeGraph!==fingerprint(graph))outcome={...outcome,status:'written',reason:null};
      if(page.status==='partial' && page.note && ['written','skipped'].includes(outcome.status))outcome={...outcome,reason:`已保存进度，仍待续抓：${page.note}`};
      if (!['written','skipped'].includes(outcome.status)) failure = outcome;
      else last = outcome;
    }
    return { outcome: failure ?? (last === 'cancelled' && !ctx.signal.aborted ? { status: 'skipped', writtenFields: [], reason: pausedCitationDirections.size ? '引文来源本轮被限流，断点已保存，稍后再点补全会继续' : '计数已由其他任务补齐', conflictPreview: null, undoToken: null } : last), used };
  }

  async function executeMetrics(scanned: ScannedItem, ctx: JobContext, fields: FieldSelection = state.fields): Promise<WriteOutcome | 'cancelled'> {
    const metrics = scanned.metrics.value ? selectedMetrics(scanned.metrics.value, fields) : null;
    if (!metrics || !metrics.length) {
      return { status: 'skipped', writtenFields: [], reason: '期刊缓存未变化', conflictPreview: null, undoToken: null };
    }
    const journal = scanned.identity.value?.journal;
    const journalKey = journal?.issn ?? journal?.issnL ?? journal?.title ?? itemKeyOf(scanned.item);
    const stored = await options.services.storage.metrics?.readMetrics(journalKey, ctx);
    if (stored?.status === 'failed') return { status: 'failed', writtenFields: [], reason: stored.error?.message ?? '已有指标读取失败，未覆盖', conflictPreview: null, undoToken: null };
    const existing = mergeJournalMetrics(scanned.stored.metrics, stored?.value ?? []);
    const missing = new Set(missingJournalSystems(existing));
    const topMissing = !existing.some(metric => metric.topJournal !== null);
    const additions = metrics.filter(metric => missing.has(metric.system) || (metric.metricName === 'Top' && topMissing)).map(metric=>({...metric,topJournal:topMissing ? metric.topJournal : null}));
    if (!additions.length) return {status:'skipped',writtenFields:[],reason:'期刊缓存未变化',conflictPreview:null,undoToken:null};
    const merged = mergeJournalMetrics(existing, additions);
    if (ctx.signal.aborted) return 'cancelled';
    const result = await options.services.storage.writeMetrics(
      { journalKey, journal, metrics: merged, schemaVersion: CONTRACTS_VERSION },
      ctx,
    );
    if (!result.value) {
      return {
        status: 'failed',
        writtenFields: [],
        reason: result.error?.message ?? '指标写入没有返回结果',
        conflictPreview: null,
        undoToken: null,
      };
    }
    return result.value;
  }

  async function executeItem(
    scanned: ScannedItem,
    writes: PlannedWrite[],
    ctx: JobContext,
    executionFields: FieldSelection = state.fields,
  ): Promise<{ outcome: RunItemOutcome; pending: number; cancelled: boolean }> {
    const results: RunItemOutcome['writes'] = [];
    const messages: string[] = [];
    let pending = 0;
    let cancelled = false;

    for (const [index, write] of writes.entries()) {
      if (ctx.signal.aborted) {
        cancelled = true;
        pending = writes.length - index;
        for (const rest of writes.slice(index)) results.push({ kind: rest.kind, status: 'pending', reason: '未执行' });
        break;
      }
      try {
        let outcome: WriteOutcome | 'cancelled';
        dispatch({ type: 'fields_active', fields: [write.kind] });
        if (write.kind === 'abstract') outcome = await executeAbstract(scanned, ctx);
        else if (write.kind === 'keywords') outcome = await executeKeywords(scanned, ctx);
        else if (write.kind === 'citations') outcome = (await executeCitations(scanned, ctx, executionFields)).outcome;
        else if (write.kind === 'metrics') outcome = await executeMetrics(scanned, ctx, executionFields);
        else {
          const store = options.services.storage.affiliations;
          const found = scanned.affiliation?.value;
          const current = store ? (await store.readAffiliation(scanned.item, ctx)).value : null;
          if (!store || !found || current?.manualEdited) {
            outcome = { status: 'skipped', writtenFields: [], reason: '机构写入通道不可用或已有手动编辑', conflictPreview: null, undoToken: null };
          } else {
            if (ctx.signal.aborted) outcome = 'cancelled';
            else outcome = (await store.writeAffiliation(scanned.item, selectedAffiliation(found, current, executionFields), ctx)).value ?? { status: 'failed', writtenFields: [], reason: '机构写入未返回结果', conflictPreview: null, undoToken: null };
          }
        }
        if (outcome === 'cancelled') {
          cancelled = true;
          pending = writes.length - index;
          results.push({ kind: write.kind, status: 'pending', reason: '已取消' });
          break;
        }
        results.push({ kind: write.kind, status: outcome.status, reason: outcome.reason });
        // 「未变化」类跳过不当作提示；其余跳过原因照常显示。
        if (outcome.reason && !(outcome.status === 'skipped' && isQuietSkipReason(outcome.reason))) {
          messages.push(outcome.reason);
        }
      } catch (error) {
        results.push({ kind: write.kind, status: 'failed', reason: sanitizeForUser(String(error)) });
        messages.push(sanitizeForUser(String(error)));
      }
      if (ctx.signal.aborted) {
        cancelled = true;
        pending = writes.length - index - 1;
        for (const rest of writes.slice(index + 1)) results.push({ kind: rest.kind, status: 'pending', reason: '未执行' });
        break;
      }
    }
    dispatch({ type: 'fields_active', fields: [] });

    const totals = tallyWrites(results);
    const status = cancelled
      ? 'cancelled'
      : totals.failed > 0
        ? 'failed'
        : totals.written > 0
          ? 'success'
          : 'partial';
    return {
      outcome: { item: scanned.item, label: scanned.label, status, writes: results, messages },
      pending,
      cancelled,
    };
  }

  function rowsForRun(): ScannedItem[] {
    if (!state.retryKeys.length) return state.rows;
    const keys = new Set(state.retryKeys);
    return state.rows.filter((row) => keys.has(itemKeyOf(row.item)));
  }

  async function run(): Promise<ScanWindowState> {
    if (disposed || !canRun(state)) return state;
    const rows = rowsForRun();
    const confirmed = new Set(state.confirmedKeys);
    const planned = rows
      .map((row) => ({ row, plan: planWrites([row], { fields: state.fields, confirmedKeys: confirmed }) }))
      .filter((entry) => entry.plan.writes.length > 0);
    const totalWrites = planned.reduce((sum, entry) => sum + entry.plan.writes.length, 0);

    jobCounter += 1;
    pausedCitationDirections.clear();
    currentJobId = `pe-ui-run-${jobCounter}`;
    controller = new AbortController();
    const ctx = makeContext(currentJobId, controller.signal);
    dispatch({ type: 'run_started', total: totalWrites });

    const outcomes: RunItemOutcome[] = [];
    let pending = 0;
    let cancelledCount = 0;
    let succeeded = 0;
    let stopped = false;

    for (const [index, entry] of planned.entries()) {
      if (ctx.signal.aborted) {
        stopped = true;
        cancelledCount += planned.length - index;
        pending += planned.slice(index).reduce((sum, item) => sum + item.plan.writes.length, 0);
        break;
      }
      const result = await executeItem(entry.row, entry.plan.writes, ctx);
      outcomes.push(result.outcome);
      if (result.cancelled) {
        stopped = true;
        pending += result.pending;
        cancelledCount += planned.length - index - 1;
        for (const rest of planned.slice(index + 1)) {
          pending += rest.plan.writes.length;
        }
        break;
      }
      if (result.outcome.status === 'success') succeeded += 1;
      const totals = tallyWrites(result.outcome.writes);
      const failedSoFar = outcomes.reduce((sum, outcome) => sum + tallyWrites(outcome.writes).failed, 0);
      ctx.reportProgress({
        total: planned.length,
        completed: index + 1,
        succeeded,
        failed: failedSoFar,
        skipped: totals.skipped,
        currentLabel: entry.row.label,
      });
    }

    const summary = summarize(outcomes, pending, cancelledCount);
    if (stopped) dispatch({ type: 'run_cancelled', summary });
    else dispatch({ type: 'run_completed', summary });
    if(!ctx.signal.aborted&&pausedCitationDirections.size&&allCitationsPaused())dispatch({type:'citation_sources_paused',message:citationPauseNotice});
    currentJobId = null;
    controller = null;
    return state;
  }

  const createdPdfKeys=new Set<string>();
  async function insertPdfItems(after:ItemRef,items:ItemRef[]|undefined,ctx:JobContext){
    if(!items?.length||ctx.signal.aborted)return;
    const pending=items.filter(item=>!createdPdfKeys.has(itemKeyOf(item)));if(!pending.length)return;
    for(const item of pending){const key=itemKeyOf(item),facts=await options.refreshLocalFacts?.(item);if(facts){options.localFacts??={};options.localFacts[key]={hasFulltext:facts.hasFulltext,fulltextPages:facts.fulltextPages??null};}}
    const loaded=await scanLocalItems(pending,{...ctx,reportProgress:()=>{}},{services:options.services,localFacts:options.localFacts,supportsItem:options.supportsItem});
    const rows:ScannedItem[]=[];
    for(const row of loaded.items){createdPdfTitles.set(itemKeyOf(row.item),row.identity.value?.title??row.label);createdPdfKeys.add(itemKeyOf(row.item));rows.push({...row,label:row.identity.value?.title??row.label,newlyCreated:true,pdfVerified:await options.readPdfVerified?.(row.item)??false,pdfIssue:await options.readPdfIssue?.(row.item)??null});}
    if(rows.length)dispatch({type:'pdf_items_inserted',after,rows});
  }
  let resolvingPdf=false;
  let manualPdfController:AbortController|null=null;
  return {
    async editAffiliations(item,kind){
      if(disposed||resolvingPdf||capabilities(state).busy)return{ok:false,message:'请先停止当前任务再编辑列表'};
      if(!options.editAffiliations)return{ok:false,message:'国家与机构编辑入口不可用'};
      const phase=state.phase,pauseReason=state.pauseReason,progress=state.progress,key=itemKeyOf(item);controller=new AbortController();
      const ctx=makeContext(`pe-affiliation-edit-${++jobCounter}`,controller.signal);
      dispatch({type:'reference_sort_started',key,label:labelOf(item)??key,activity:kind==='country'?'国家列表':'机构列表'});
      try{
        const result=await options.editAffiliations(item,kind,ctx),row=state.rows.find(value=>itemKeyOf(value.item)===key);
        const value=(await options.services.storage.affiliations?.readAffiliation(item,{...ctx,signal:new AbortController().signal}))?.value;
        if(row&&value)dispatch({type:'item_updated',row:{...row,stored:{...row.stored,affiliation:value}}});
        return result;
      }catch(error){return{ok:false,message:sanitizeForUser(String(error))}}
      finally{controller=null;dispatch({type:'reference_sort_finished',phase,pauseReason,progress})}
    },
    async editJournals(item){
   if(disposed||resolvingPdf||capabilities(state).busy)return{ok:false,message:'请先停止当前任务再编辑期刊'};
   if(!options.editJournals)return{ok:false,message:'期刊编辑入口不可用'};
   const phase=state.phase,pauseReason=state.pauseReason,progress=state.progress,key=itemKeyOf(item),row=state.rows.find(value=>itemKeyOf(value.item)===key);
   controller=new AbortController();
   const ctx=makeContext(`pe-journal-edit-${++jobCounter}`,controller.signal);
   dispatch({type:'reference_sort_started',key,label:labelOf(item)??key,activity:'期刊列表'});
   try{
    const result=await options.editJournals(item,row?.identity?.value??null,ctx);
    return result;
   }catch(error){return{ok:false,message:sanitizeForUser(String(error))}}
   finally{controller=null;dispatch({type:'reference_sort_finished',phase,pauseReason,progress})}
   },
   async sortReferences(item,direction='references',sorting=false){
      if(disposed||resolvingPdf||capabilities(state).busy)return{ok:false,message:'请先停止当前任务再排序'};
      if(!options.sortReferences)return{ok:false,message:'手动排序入口不可用'};
      const phase=state.phase,pauseReason=state.pauseReason,progress=state.progress,key=itemKeyOf(item);
      controller=new AbortController();const ctx=makeContext(`pe-manual-reference-order-${++jobCounter}`,controller.signal);
      dispatch({type:'reference_sort_started',key,label:labelOf(item)??key,...(direction==='citations'?{activity:'被引文献列表'}:{})});
      try{
        const result=await options.sortReferences(item,ctx,direction,sorting);
        const row=state.rows.find(value=>itemKeyOf(value.item)===key);
        if(row){const identity=(await options.services.storage.resolveIdentity(item,{...ctx,signal:new AbortController().signal})).value;
          const summary=identity?await options.services.storage.readCitationSummary?.(identity,direction,{...ctx,signal:new AbortController().signal}):null;
          if(summary?.value)dispatch({type:'item_updated',row:{...row,stored:{...row.stored,citationCounts:{...row.stored.citationCounts,[direction==='references'?'referenced':'citing']:summary.value.count},citationPending:{citing:direction==='citations'?summary.value.pending:row.stored.citationPending?.citing??false,referenced:direction==='references'?summary.value.pending:row.stored.citationPending?.referenced??false},...(direction==='references'?{referenceOrderConfirmed:summary.value.referenceOrderConfirmed}:{})},fieldMessages:{...row.fieldMessages,citations:result.message}}});
        }
        return result;
      }catch(error){return{ok:false,message:sanitizeForUser(String(error))}}
      finally{controller=null;dispatch({type:'reference_sort_finished',phase,pauseReason,progress})}
    },
    async resolvePdfIssue(item){
      if(disposed||resolvingPdf||capabilities(state).busy)return {ok:false,message:'请先停止当前任务再处理全文异常'};
      if(!options.resolvePdfIssue)return {ok:false,message:'PDF 拆分入口不可用'};
      resolvingPdf=true;
      try {
        const ctx=makeContext(`pe-pdf-split-${++jobCounter}`,new AbortController().signal);
        const result=await options.resolvePdfIssue(item,ctx);
        await insertPdfItems(item,result.createdItems,ctx);
        const row=state.rows.find(row=>itemKeyOf(row.item)===itemKeyOf(item));
        if(row){const facts=await options.refreshLocalFacts?.(item);const issue=await options.readPdfIssue?.(item)??null;
          dispatch({type:'item_updated',row:{...row,pdfIssue:issue,pdfVerified:await options.readPdfVerified?.(item)??false,...(facts?{localFulltext:facts.hasFulltext,localFulltextPages:facts.fulltextPages??null}:{}),fieldMessages:{...row.fieldMessages,fulltext:result.message}}});}
        return result;
      }catch(error){return {ok:false,message:sanitizeForUser(String(error))};}
      finally{resolvingPdf=false;}
    },
    async refreshFulltext(item,message){
      if(disposed)return;
      const facts=await options.refreshLocalFacts?.(item);
      if(disposed||!facts)return;
      const key=itemKeyOf(item),row=state.rows.find(row=>itemKeyOf(row.item)===key);if(!row)return;
      options.localFacts??={};options.localFacts[key]={...options.localFacts[key],hasFulltext:facts.hasFulltext,fulltextPages:facts.fulltextPages??null};
      dispatch({type:'item_updated',row:{...row,localFulltext:facts.hasFulltext,localFulltextPages:facts.fulltextPages??null,fieldMessages:{...row.fieldMessages,fulltext:message}}});
    },
    async importLocalPdf(item){
      if(disposed||resolvingPdf||capabilities(state).busy)return {ok:false,message:'请先结束当前任务再导入 PDF'};
      if(!options.importLocalPdf)return {ok:false,message:'PDF 导入入口不可用'};
      resolvingPdf=true;
      const operation=new AbortController();manualPdfController=operation;
      try{
        const result=await options.importLocalPdf(item,operation.signal);
        if(!result.ok||disposed)return result;
        const facts=await options.refreshLocalFacts?.(item),key=itemKeyOf(item);
        const row=state.rows.find(row=>itemKeyOf(row.item)===key);
        if(row&&facts){
          options.localFacts??={};
          options.localFacts[key]={...options.localFacts[key],hasFulltext:facts.hasFulltext,fulltextPages:facts.fulltextPages??null};
          dispatch({type:'item_updated',row:{...row,localFulltext:facts.hasFulltext,localFulltextPages:facts.fulltextPages??null,fieldMessages:{...row.fieldMessages,fulltext:result.message}}});
        }
        return result;
      }catch(error){return{ok:false,message:sanitizeForUser(String(error))}}
      finally{resolvingPdf=false;manualPdfController=null}
    },
    clearDoiCache(){
      const cleared=options.doiCache?.clearAll()??0;
      dispatch({type:'message',message:{tone:'info',text:cleared?`已清除 ${cleared} 条无效 DOI 缓存，下次补全会重新查询。`:'没有需要清除的无效 DOI 缓存。'}});
      return cleared;
    },
    doiCacheSize(){
      return options.doiCache?.size()??0;
    },
    get state() {
      return state;
    },
    get currentJobId() {
      return currentJobId;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setScope(scope) {
      dispatch({ type: 'scope_changed', scope });
    },
    toggleField(field, enabled) {
      dispatch({ type: 'field_toggled', field, enabled });
    },
    toggleColumn(column, enabled) {
      const group = SCAN_COLUMNS.find(def => def.key === column)!.group;
      const columns = Object.fromEntries(SCAN_COLUMNS.map(def => [def.key, columnEnabled(state.fields, def.key)]));
      columns[column] = enabled;
      const groupEnabled = SCAN_COLUMNS.some(def => def.group === group && columns[def.key]);
      dispatch({ type: 'options_reset', fields: createFieldSelection({ ...state.fields, columns, [group]: groupEnabled }) });
    },
    resetOptions() {
      dispatch({ type: 'options_reset', fields: createFieldSelection() });
    },
    confirmReview(key) {
      dispatch({ type: 'review_confirmed', key });
    },
    async scan() {
      if (disposed || !canScan(state)) return state;
      jobCounter += 1;
      currentJobId = `pe-ui-scan-${jobCounter}`;
      controller = new AbortController();
      const ctx = makeContext(currentJobId, controller.signal);
      dispatch({ type: 'scan_started', label: '正在扫描缺口，只读取，不写入。' });
      try {
        const outcome = await scanItems(state.scope.items, state.fields, ctx, {
          services: options.services,
          resolveLabel: labelOf,
          localFacts: options.localFacts, supportsItem: options.supportsItem,
          journalCache: journalCacheForRun,
        });
        if (outcome.cancelled || ctx.signal.aborted) dispatch({ type: 'scan_cancelled' });
        else dispatch({ type: 'scan_succeeded', rows: outcome.items, skipped: outcome.skipped });
      } catch (error) {
        dispatch({ type: 'scan_failed', message: String(error) });
      } finally {
        currentJobId = null;
        controller = null;
      }
      return state;
    },
    async refreshLocal() {
      if (disposed) return state;
      if (capabilities(state).busy) return state;
      jobCounter += 1;
      currentJobId = `pe-ui-local-${jobCounter}`;
      const localController = new AbortController();
      controller = localController;
      const ctx = makeContext(currentJobId, localController.signal);
      try {
        const outcome = await scanLocalItems(state.scope.items, ctx, {
          services: options.services,
          resolveLabel: labelOf,
          localFacts: options.localFacts, supportsItem: options.supportsItem,
        });
        if (!ctx.signal.aborted && controller === localController) {
          // 列表的条目集合保持不变：按打开窗口时的顺序对齐；读不到数据的条目沿用上一次的结果。
          const previous = new Map(state.rows.map((row) => [itemKeyOf(row.item), row]));
          const fresh = new Map(outcome.items.map((row) => [itemKeyOf(row.item), row]));
          const pick = (item: ItemRef): ScannedItem | undefined => {
            const key = itemKeyOf(item);
            const before = previous.get(key);
            const now = fresh.get(key);
            if (!now) return before;
            // identity 为 not_requested 说明这次没读到，用上次的数据而不是清空。
            if (before && (now.identity.status === 'not_requested' || now.keywords.status === 'not_requested')) {
              // 本地重读不查关键词：保留上一轮的结果，否则刷新一次关键词列就变空。
              const keepKeywords = now.keywords.status === 'not_requested' ? before.keywords : now.keywords;
              return {
                ...(now.identity.status === 'not_requested' ? before : now),
                keywords: keepKeywords,
                existingKeywords: now.existingKeywords.length ? now.existingKeywords : before.existingKeywords,
              };
            }
            return now;
          };
          const ordered = state.scope.items
            .map((item) => pick(item))
            .filter((row): row is ScannedItem => Boolean(row));
          for(let i=0;i<ordered.length;i++)if(createdPdfKeys.has(itemKeyOf(ordered[i]!.item)))ordered[i]={...ordered[i]!,newlyCreated:true};
          if(options.readPdfIssue)for(let i=0;i<ordered.length;i++)ordered[i]={...ordered[i]!,pdfIssue:await options.readPdfIssue(ordered[i]!.item)};
          if(options.readPdfVerified)for(let i=0;i<ordered.length;i++)ordered[i]={...ordered[i]!,pdfVerified:await options.readPdfVerified(ordered[i]!.item)};
          dispatch({
            type: 'local_loaded',
            rows: ordered.length ? ordered : outcome.items,
            skipped: outcome.skipped,
            label: `已载入本地状态：${ordered.length} 篇；正文与全文为库里现有内容。`,
          });
        }
      } catch (error) {
        dispatch({ type: 'local_failed', message: `载入本地状态失败：${String(error)}` });
      } finally {
        if (controller === localController) {
          currentJobId = null;
          controller = null;
        }
      }
      return state;
    },
    async fillGaps() {
      if (disposed || !canFill(state)) return state;
      const refs = [...state.scope.items];
      const fields = { ...state.fields };
      jobCounter += 1;
      pausedCitationDirections.clear();
      currentJobId = `pe-ui-fill-${jobCounter}`;
      controller?.abort();
      controller = new AbortController();
      const ctx = makeContext(currentJobId, controller.signal);
      // 子服务的进度不能把整个列表的分母改为单篇或单字段数。
      let currentColumnLabel='';
      const itemCtx = { ...ctx, skipPdfIdentity: !columnEnabled(fields,'fulltext'), reportProgress: (update: Partial<JobProgress>) => {
        if (!ctx.signal.aborted && state.phase === 'running' && update.currentLabel) {
          const title=state.rows.find(row=>itemKeyOf(row.item)===state.activeItemKey)?.label??'';
          dispatch({type:'run_progress',progress:{currentLabel:`${title}—${currentColumnLabel}\n${update.currentLabel}`}});
        }
      } };
      const outcomes: RunItemOutcome[] = [];
      let alreadyComplete = 0;
      dispatch({ type: 'fill_started', total: refs.length });
      /** 每篇结束后统一推进进度：跳过的条目也要算作已处理。 */
      const reportDone = (item: ItemRef, index: number): void => {
        dispatch({ type: 'run_progress', progress: {
          total: refs.length, completed: index + 1,
          succeeded: outcomes.filter(outcome => outcome.status === 'success').length,
          failed: outcomes.filter(outcome => outcome.status === 'failed').length,
          currentLabel: labelOf(item) ?? itemKeyOf(item),
        } });
      };
      try {
        for (const [index, item] of refs.entries()) {
          if (ctx.signal.aborted) break;
          const key = itemKeyOf(item);
          // 已经具备所选信息的条目不再逐个查询：本地状态已经说明没有缺口，
          // 继续跑只会重复请求接口并把已完成的条目重新算成待补全。
          let knownRow = state.rows.find(row => itemKeyOf(row.item) === key) ?? null;
          if(options.refreshLocalFacts){
            const local=await options.refreshLocalFacts(item);
            if(ctx.signal.aborted)break;
            const keywordTags=local.tags?keywordTagsOf(local.tags):null;
            options.localFacts??={};
            options.localFacts[key]={...options.localFacts[key],hasFulltext:local.hasFulltext,fulltextPages:local.fulltextPages??null,...(keywordTags?{keywordTags}:{}),...(local.doi!==undefined?{doi:local.doi}:{}),...(local.title!==undefined?{title:local.title}:{})};
            if(knownRow){
              knownRow={...knownRow,localFulltext:local.hasFulltext,localFulltextPages:local.fulltextPages??null,...(keywordTags?{existingKeywords:keywordTags}:{})};
              dispatch({type:'item_updated',row:knownRow});
            }
          }
          dispatch({ type: 'item_started', key, label: labelOf(item) ?? key });
          try {
            let currentRow = state.rows.find(row => itemKeyOf(row.item) === key);
            if(!currentRow){const local=await scanLocalItems([item],itemCtx,{services:options.services,localFacts:options.localFacts,resolveLabel:labelOf,supportsItem:options.supportsItem});currentRow=local.items[0];if(currentRow)dispatch({type:'item_updated',row:currentRow});}
            /**
             * 示例/测试 DOI、格式无效 DOI、或负缓存命中：补全前直接跳过，不发起任何外部请求。
             * 标红显示原因，并在汇总里单列「DOI 无效」而不是失败。
             */
            const factsRow = options.localFacts?.[key];
            const doiValue = factsRow?.doi ?? currentRow?.identity.value?.doi ?? null;
            const titleValue = factsRow?.title ?? currentRow?.identity.value?.title ?? currentRow?.label ?? null;
            const doiAssessment = assessDoi(doiValue);
            const preIssue = doiIssueOf({ doi: doiValue, title: titleValue });
            const cacheHit = !preIssue && doiAssessment.validity === 'valid' && doiAssessment.normalized
              ? Boolean(options.doiCache?.read(doiAssessment.normalized))
              : false;
            if(preIssue || cacheHit){
              const issue = preIssue ?? 'unresolvable';
              const reason = identityIssueReason(issue);
              if(!currentRow){ reportDone(item, index); continue; }
              currentRow = { ...currentRow, identityIssue: issue, fieldMessages: { ...currentRow.fieldMessages, abstract: reason } };
              dispatch({type:'item_updated',row:currentRow});
              outcomes.push({ item, label: currentRow.label ?? key, status: 'not_found', writes: [], messages: [reason], invalidDoi: true });
              reportDone(item, index);
              continue;
            }
            const writes: RunItemOutcome['writes'] = [];
            const messages: string[] = [];
            let queryFailed = false;
            let pdfBlocked=false;let pdfMessage='';let pdfPending=false;
            let pdfChecked=false;
            const verifyPdf=async(label:string)=>{if(!columnEnabled(fields,'fulltext'))return;if(!currentRow?.localFulltext||currentRow.unsupportedReason||!options.verifyPdf||pdfChecked)return;pdfChecked=true;currentColumnLabel=label;dispatch({type:'run_progress',progress:{currentLabel:`${currentRow.label}—${label}`}});const check=await options.verifyPdf(item,itemCtx);if(ctx.signal.aborted)return;await insertPdfItems(item,check.createdItems,itemCtx);pdfBlocked=!check.ok&&!check.pending;pdfPending=Boolean(check.pending);pdfMessage=check.message;if(!check.hasPdf){currentRow={...currentRow,localFulltext:false,localFulltextPages:null,pdfIssue:null,pdfVerified:false};options.localFacts??={};options.localFacts[key]={...options.localFacts[key],hasFulltext:false};dispatch({type:'item_updated',row:currentRow});}if(pdfBlocked||check.pending){messages.push(pdfMessage);currentRow={...currentRow,fieldMessages:{...currentRow.fieldMessages,fulltext:pdfMessage}};dispatch({type:'item_updated',row:currentRow});}};
            /**
             * PDF 身份核对只在勾选「全文」时做。
             *
             * 用户明确要求：没勾全文就不比对 PDF 题名/DOI，勾了摘要也不比对。
             * 其余列即使间接用到 PDF（摘要的本地 PDF 兜底来源、参考文献排序），
             * 也只在实际读取时由 guardExtract 自行把关，不在补全开头批量开 PDF。
             */
            if(columnEnabled(fields,'fulltext'))await verifyPdf('全文');
            if(ctx.signal.aborted)break;
            const update = (incoming: ScannedItem, field: ScanField): ScannedItem => {
              const latest = state.rows.find(row => itemKeyOf(row.item) === key);
              currentRow = { ...incoming,
                journalName: incoming.journalName ?? latest?.journalName ?? currentRow?.journalName ?? null,
                route: incoming.route ?? latest?.route ?? currentRow?.route ?? null,
                routeHint: incoming.routeHint ?? latest?.routeHint ?? currentRow?.routeHint ?? null,
                cnSearch: incoming.cnSearch?.length ? incoming.cnSearch : latest?.cnSearch ?? currentRow?.cnSearch ?? [],
                stored: { ...incoming.stored, metrics: incoming.stored.metrics.length ? incoming.stored.metrics : latest?.stored.metrics ?? incoming.stored.metrics, affiliation: incoming.stored.affiliation ?? latest?.stored.affiliation ?? null },
                existingAbstract: incoming.existingAbstract?.trim() ? incoming.existingAbstract : latest?.existingAbstract ?? incoming.existingAbstract,
                abstract: field === 'abstract' ? incoming.abstract : currentRow?.abstract ?? incoming.abstract,
                fulltext: field === 'fulltext' ? incoming.fulltext : currentRow?.fulltext ?? incoming.fulltext,
                citations: field === 'citations' ? incoming.citations : currentRow?.citations ?? incoming.citations,
                metrics: field === 'metrics' ? incoming.metrics : currentRow?.metrics ?? incoming.metrics,
                affiliation: field === 'affiliation' ? incoming.affiliation : currentRow?.affiliation ?? incoming.affiliation,
                /**
                 * 关键词结果和「已写入的标签」都不属于本次重扫的字段：
                 * `scanOne` 只查被勾选的那一列，其余字段是 `not_requested`。
                 * 不显式保留的话，刚写入（或刚查到）的关键词会立刻被空状态覆盖。
                 */
                keywords: field === 'keywords' ? incoming.keywords : currentRow?.keywords ?? incoming.keywords,
                existingKeywords: incoming.existingKeywords.length
                  ? incoming.existingKeywords
                  : currentRow?.existingKeywords ?? incoming.existingKeywords,
                fieldMessages: { ...currentRow?.fieldMessages },
                /**
                 * PDF 核对结果不属于扫描字段：`scanItems` 不产出它们，直接展开会把已有的
                 * `pdfVerified` 冲成 undefined，全文格的 `*` 于是又冒出来（核对完再消失），
                 * 看起来像内容变了。这里显式保留。
                 */
                pdfVerified: incoming.pdfVerified ?? currentRow?.pdfVerified ?? latest?.pdfVerified ?? false,
                pdfIssue: incoming.pdfIssue ?? currentRow?.pdfIssue ?? latest?.pdfIssue ?? null,
                newlyCreated: incoming.newlyCreated ?? currentRow?.newlyCreated ?? false,
              };
              dispatch({ type: 'item_updated', row: currentRow });
              return currentRow;
            };
            // The visible column order is the execution order. Never skip a whole
            // item because one field is complete or one source is paused.
            /**
             * 指标类列（Top / 分区 / IF）共用同一批来源：按列分别抓取会为同一期刊
             * 重复请求，且先抓到的子集又不完整。这里一次取回所有已启用指标列需要的体系，
             * 其余指标列随后直接复用。
             */
            const metricsColumns = Object.fromEntries(
              SCAN_COLUMNS.map(def => [def.key, columnEnabled(fields, def.key)]),
            );
            const metricsOnly = createFieldSelection({
              abstract: false, fulltext: false, citations: false, metrics: true, affiliation: false,
              columns: metricsColumns,
            });
            for (const column of SCAN_COLUMNS) {
              if (ctx.signal.aborted) break;
              if (!columnEnabled(fields,column.key)) continue;
              if(pdfBlocked)continue;
              const field:ScanField=column.group;
              /**
               * 全文列：补全只做本地检测——已有 PDF 的页数、文件可用性、题名/DOI 是否匹配。
               *
               * 这里刻意不调用任何下载/打开浏览器的通道：那是条目右键「查找全文」的职责。
               * 补全如果没有 PDF，只如实标注缺失，绝不因为跑一次补全就自动抓取或弹出页面。
               */
              if(field==='fulltext'){
                if(!currentRow||currentRow.unsupportedReason)continue;
                const row=currentRow;
                currentColumnLabel=column.label;
                dispatch({type:'run_progress',progress:{currentLabel:`${row.label}—${column.label}`}});
                dispatch({type:'fields_active',fields:['fulltext']});
                try{
                  const facts=await options.refreshLocalFacts?.(item);
                  if(ctx.signal.aborted)break;
                  if(facts){
                    options.localFacts??={};
                    options.localFacts[key]={...options.localFacts[key],hasFulltext:facts.hasFulltext,fulltextPages:facts.fulltextPages??null,...(facts.hasPdfRecord===undefined?{}:{hasPdfRecord:facts.hasPdfRecord})};
                  }
                  const available=facts?.hasFulltext??Boolean(row.localFulltext);
                  const pages=facts?.fulltextPages??row.localFulltextPages??null;
                  const issue=available?await options.readPdfIssue?.(item)??null:null;
                  const verified=available?Boolean(await options.readPdfVerified?.(item)):false;
                  if(ctx.signal.aborted)break;
                  const damaged=facts?.damagedPdfCount??0;
                  const damagedNote=damaged
                    ? `；另 ${damaged} 份 PDF 损坏或无法读取${facts?.damagedPdfNames?.length?`（${facts.damagedPdfNames.join('、')}）`:''}`
                    : '';
                  // 待人工确认（核对队列）时保留 verifyPdf 的原话，别被“尚未核对”冲掉。
                  const matchNote=pdfPending&&pdfMessage
                    ? pdfMessage
                    : issue?'题名/DOI 与条目不符，待确认拆分':verified?'题名/DOI 已核对一致':'题名/DOI 尚未核对';
                  const message=available
                    ? `本地 PDF：${pages?`${pages} 页`:'页数未知（可能尚未索引）'}；${matchNote}${damagedNote}`
                    : facts?.hasPdfRecord
                      ? `有 PDF 附件记录，但本地文件未同步，当前不可用；补全只检测，不下载${damagedNote}`
                      : `本地没有 PDF；补全只检测页数、可用性与题名匹配，不下载。需要时右键条目「查找全文」${damagedNote}`;
                  currentRow={...row,localFulltext:available,localFulltextPages:pages,pdfIssue:issue,pdfVerified:verified,fieldMessages:{...row.fieldMessages,fulltext:message}};
                  dispatch({type:'item_updated',row:currentRow});
                  messages.push(message);
                }catch(error){
                  if(!ctx.signal.aborted){
                    const message=sanitizeForUser(String(error));
                    messages.push(message);
                    currentRow={...row,fieldMessages:{...row.fieldMessages,fulltext:message}};
                    dispatch({type:'item_updated',row:currentRow});
                  }
                }finally{dispatch({type:'fields_active',fields:[]});}
                continue;
              }
              const only=createFieldSelection({abstract:false,fulltext:false,citations:false,metrics:false,affiliation:false,[field]:true,columns:Object.fromEntries(SCAN_COLUMNS.map(def=>[def.key,def.key===column.key]))});
              if(currentRow&&!missingInformation(currentRow,only).includes(field))continue;
              if(column.key==='referenceOrder'&&!currentRow?.stored.citationPending?.referenced){
                if(currentRow&&(currentRow.stored.citationCounts.referenced??0)>0&&currentRow.stored.referenceOrderConfirmed===false){
                  // 不能因为缺 PDF 就静默跳过：用户看到的是「有参考文献、但排序一直是未确认」。
                  if(!pdfBlocked)await verifyPdf('排序');
                  if(ctx.signal.aborted)break;
                  if(pdfBlocked)continue;
                  if(!currentRow.localFulltext){
                    currentRow={...currentRow,fieldMessages:{...currentRow.fieldMessages,citations:'没有本地 PDF，暂不能按原文编号确认排序；补全全文后再点这一格'}};
                    dispatch({type:'item_updated',row:currentRow});
                    continue;
                  }
                }else{
                  await verifyPdf('排序');if(ctx.signal.aborted)break;if(pdfBlocked)continue;
                }
              }
              if(column.key==='journalName')continue; // local publicationTitle is read-only
              /**
               * 引文不看 `pausedCitationDirections`。
               *
               * 那个集合只说明「本轮有来源被限流/拒绝」，不是「这篇没活可干」：被停用的可能只是
               * Semantic Scholar，而 OpenAlex 还有游标。按方向整轮跳过会让后面的每一篇都
               * 带着「+」被记成跳过，连能抓的来源也一起停掉。
               * 真正的限速由服务层的 `rateLimiter` 与每任务 `denied` 集合负责：
               * 被停用的来源不会再发网络请求，没被停用的来源照常续抓。
               */
              currentColumnLabel=column.label;
              dispatch({ type: 'run_progress', progress: { currentLabel: `${labelOf(item) ?? currentRow?.label ?? key}—${column.label}` } });
              try {
                const scanned = await scanItems([item], field === 'metrics' ? metricsOnly : only, itemCtx, {
                  services: options.services, resolveLabel: labelOf,
                  localFacts: options.localFacts, supportsItem: options.supportsItem, journalCache: journalCacheForRun,
                  onField: (row, _field, running) => {
                    const merged = update(row, field);
                    if (running) delete merged.fieldMessages![field];
                    dispatch({ type: 'fields_active', fields: running ? [field] : [] });
                  },
                });
                if (ctx.signal.aborted) break;
                const found = scanned.items[0];
                if (!found) continue;
                const row = update(found, field);
                const plan = planWrites([row], { fields: only, confirmedKeys: new Set(state.confirmedKeys) });
                const result = await executeItem(row, plan.writes, itemCtx, only);
                writes.push(...result.outcome.writes);
                messages.push(...result.outcome.messages);
                /**
                 * 关键词写进库以后必须以库里的标签为准重读一次：
                 * `localFacts.keywordTags` 是打开窗口时的快照，写之前是空的，
                 * 直接拿它重画会让刚写好的关键词立刻变回「尚无关键词」。
                 */
                if (result.outcome.writes.some(write => write.kind === 'keywords' && write.status === 'written')) {
                  const facts = await options.refreshLocalFacts?.(item);
                  if (ctx.signal.aborted) break;
                  const written = row.keywords.value?.keywords ?? [];
                  const liveTags = facts?.tags ? keywordTagsOf(facts.tags) : [];
                  if (liveTags.length) row.existingKeywords = liveTags;
                  else if (written.length) row.existingKeywords = [...new Set([...row.existingKeywords, ...written])];
                  options.localFacts ??= {};
                  options.localFacts[key] = {
                    ...options.localFacts[key],
                    hasFulltext: facts?.hasFulltext ?? options.localFacts[key]?.hasFulltext ?? Boolean(row.localFulltext),
                    keywordTags: row.existingKeywords,
                  };
                }
                const source = row[field];
                const explanation = result.outcome.messages.join('；') || source?.error?.message || row.identity.error?.message || source?.note;
                const fieldNote = fieldMessageFor(field, explanation);
                if (fieldNote && !isQuietSkipReason(fieldNote)) row.fieldMessages![field] = sanitizeForUser(fieldNote).slice(0, 400);
                if (source?.status === 'failed' || row.identity.status === 'failed') {
                  queryFailed = true;
                  messages.push(`${SCAN_FIELD_LABELS[field]}：${sanitizeForUser(source?.error?.message ?? row.identity.error?.message ?? '查询失败')}`);
                }
                if (ctx.signal.aborted) break;
                const local = await scanLocalItems([item], itemCtx, { services: options.services, resolveLabel: labelOf, localFacts: options.localFacts, supportsItem: options.supportsItem });
                const fresh = local.items[0];
                currentRow = fresh && fresh.identity.status !== 'not_requested'
                  ? { ...row, ...fresh, stored: {...fresh.stored,metrics:fresh.stored.metrics.length ? fresh.stored.metrics : row.stored.metrics,affiliation:fresh.stored.affiliation ?? row.stored.affiliation}, abstract: row.abstract, fulltext: row.fulltext, metrics: row.metrics, citations: row.citations, affiliation: row.affiliation, fieldMessages: row.fieldMessages,
                      // 本地重读不查关键词（`keywords` 是 not_requested），展开 fresh 会把它冲掉。
                      keywords: row.keywords,
                      existingKeywords: fresh.existingKeywords.length ? fresh.existingKeywords : row.existingKeywords,
                      // 本地事实可能是打开窗口时的旧快照：已知期刊名别被清空。
                      journalName: fresh.journalName ?? row.journalName ?? null,
                route: fresh.route ?? row.route ?? null,
                routeHint: fresh.routeHint ?? row.routeHint ?? null,
                cnSearch: fresh.cnSearch?.length ? fresh.cnSearch : row.cnSearch ?? [],
                      // 本地重读不产出 PDF 核对结果，展开 fresh 会把它们清空，全文格的 * 又会出现。
                      pdfVerified: fresh.pdfVerified ?? row.pdfVerified ?? false,
                      pdfIssue: fresh.pdfIssue ?? row.pdfIssue ?? null,
                      newlyCreated: row.newlyCreated ?? fresh.newlyCreated ?? false }
                  : row;
                rememberMetrics(currentRow);
                dispatch({ type: 'item_updated', row: currentRow });
              } catch (error) {
                if (ctx.signal.aborted) break;
                queryFailed = true;
                const message = sanitizeForUser(String(error));
                messages.push(`${SCAN_FIELD_LABELS[field]}：${message}`);
                if (currentRow) {
                  currentRow = { ...currentRow, fieldMessages: { ...currentRow.fieldMessages, [field]: message.slice(0, 400) } };
                  dispatch({ type: 'item_updated', row: currentRow });
                }
              } finally { dispatch({ type: 'fields_active', fields: [] }); }
            }
            if(currentRow&&options.readPdfIssue&&!ctx.signal.aborted){currentRow={...currentRow,pdfIssue:await options.readPdfIssue(item)};dispatch({type:'item_updated',row:currentRow});}
            if(currentRow&&options.readPdfVerified&&!ctx.signal.aborted){currentRow={...currentRow,pdfVerified:await options.readPdfVerified(item)};dispatch({type:'item_updated',row:currentRow});}
            const totals = tallyWrites(writes);
            // 所有已尝试来源都返回「无记录/404」且没有写入：记负缓存，下一轮补全直接跳过。
            if(!ctx.signal.aborted && doiAssessment.validity==='valid' && doiAssessment.normalized
              && !totals.written && !totals.failed && looksAllSourcesNotFound(currentRow ?? null)){
              options.doiCache?.write(doiAssessment.normalized,'所有来源无记录');
            }
            outcomes.push({ item, label: currentRow?.label ?? key, writes, messages,
              // 引文单元格还带「+」时单独计数：这些不是跳过，而是下次补全要继续。
              citationPending: Boolean(currentRow?.stored.citationPending?.citing || currentRow?.stored.citationPending?.referenced),
              status: ctx.signal.aborted ? 'cancelled' : queryFailed || totals.failed ? 'failed' : totals.written ? 'success' : 'partial' });
            if (ctx.signal.aborted) break;
          } catch (error) {
            outcomes.push({ item, label: labelOf(item) ?? key, status: 'failed', writes: [], messages: [sanitizeForUser(String(error))] });
          }
          reportDone(item, index);
        }
        const summary = summarize(outcomes, Math.max(0, refs.length - outcomes.length), ctx.signal.aborted ? Math.max(0, refs.length - outcomes.length) : 0, alreadyComplete);
        dispatch({ type: ctx.signal.aborted ? 'run_cancelled' : 'run_completed', summary });
        if(!ctx.signal.aborted&&pausedCitationDirections.size&&allCitationsPaused())dispatch({type:'citation_sources_paused',message:citationPauseNotice});
      } catch (error) {
        dispatch({ type: 'run_failed', message: sanitizeForUser(String(error)) });
      } finally {
        dispatch({ type: 'fields_active', fields: [] });
        currentJobId = null;
        controller = null;
      }
      return state;
    },
    async run() {
      return run();
    },
    cancel() {
      if (!capabilities(state).canCancel) return;
      // 先中断（在途 HTTP 会被 cancellerReceiver 真正取消），再切状态，
      // 这样「补全中…」立刻消失、进度数字不再变化，用户马上看到「正在停止…」。
      controller?.abort();
      dispatch({ type: 'cancelling' });
      dispatch({ type: 'fields_active', fields: [] });
      armCancelWatchdog();
    },
    async retry() {
      if (disposed || !canRetry(state) || !state.summary) return state;
      const attempted = new Set(state.summary.items.map((item) => itemKeyOf(item.item)));
      const keys = [
        ...state.summary.items
          .filter((item) => item.status !== 'success')
          .map((item) => itemKeyOf(item.item)),
        ...state.rows.filter((row) => !attempted.has(itemKeyOf(row.item))).map((row) => itemKeyOf(row.item)),
      ];
      const unique = [...new Set(keys)];
      if (!unique.length) return state;
      dispatch({ type: 'retry_prepared', keys: unique });
      return run();
    },
    async manualAbstract(input) {
      if (disposed) return { ok: false, message: '窗口已关闭，摘要未写入。' };
      const key = itemKeyOf(input.item);
      const row = state.rows.find((entry) => itemKeyOf(entry.item) === key) ?? null;
      const invalid = validateManualAbstract(input.text);
      if (invalid) return { ok: false, message: invalid };
      const text = input.text.replace(/\r\n?/g, '\n').trim();
      jobCounter += 1;
      const ctx = makeContext(`pe-ui-manual-${jobCounter}`, new AbortController().signal);
      const updateAbstract = (text: string | null): void => {
        const latest = state.rows.find(entry => itemKeyOf(entry.item) === key) ?? row;
        if (latest) dispatch({ type: 'item_updated', row: { ...latest, existingAbstract: text } });
      };
      const readLatest = async () => {
        const result = await options.services.storage.readAbstract(input.item, ctx);
        if (!result.value || !['success', 'partial'].includes(result.status)) throw Error(result.error?.message ?? '无法核对条目当前摘要，请稍后重试');
        return result.value.text;
      };
      try {
      const current = await readLatest();
      // 用户能随时改摘要，但只在「编辑的是同一份内容」时才写：
      // 打开编辑区后别的流程补上了摘要（或用户改了别处），这里只刷新列表，避免覆盖。
      const expected = input.expectedCurrentValue ?? null;
      if ((current ?? '').trim() !== (expected ?? '').trim()) {
        updateAbstract(current);
        return current?.trim() === text
          ? { ok: true, message: '该摘要已保存。' }
          : { ok: false, message: '摘要已在别处改动，已刷新为最新内容；请确认后再保存。' };
      }
      const request: AbstractWriteRequest = {
        item: input.item,
        expectedCurrentValue: current,
        text,
        provenance: createProvenance({
          provider: 'manual-paste',
          sourceUrl: input.sourceUrl,
          fetchedAt: now(),
          schemaVersion: CONTRACTS_VERSION,
          method: 'manual-paste',
          note: current?.trim() ? '用户在补全窗口里手动修改摘要，覆盖原内容' : '用户从来源页面复制摘要后粘贴，写入即视为人工确认',
        }),
        userConfirmed: true,
      };
        const result = await options.services.storage.writeAbstract(request, ctx);
        if (!result.value) {
          const reason = result.error?.message ?? result.note ?? '没有返回结果';
          return { ok: false, message: `摘要未写入：${sanitizeForUser(reason)}` };
        }
        if (result.value.status !== 'written') {
          if (result.value.status === 'conflict') {
            const latest = await readLatest();
            if (latest?.trim()) {
              updateAbstract(latest);
              return latest.trim() === text
                ? { ok: true, message: '该摘要已保存。' }
                : { ok: false, message: '保存期间条目已补齐摘要，已刷新列表并保留现有内容。' };
            }
          }
          const reason = result.value.reason ?? result.value.status;
          return { ok: false, message: `摘要未写入：${sanitizeForUser(reason)}` };
        }
        // 行内立即更新，不必重新联网扫描。
        updateAbstract(text);
        return { ok: true, message: `已保存手动摘要：${text.length} 字。` };
      } catch (error) {
        return { ok: false, message: `摘要写入失败：${sanitizeForUser(String(error))}` };
      }
    },
    dispose() {
      disposed = true;
      clearCancelWatchdog();
      controller?.abort();
      manualPdfController?.abort();
      listeners.clear();
    },
  };
}
