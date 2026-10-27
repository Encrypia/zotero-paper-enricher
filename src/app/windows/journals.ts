import { createFieldSelection } from '../../ui/types.js';
import { mergeJournalMetrics, missingJournalSystems } from '../../contracts/journal-cache.js';
import type { JobContext, JobProgress } from '../../contracts/jobs.js';
import { CONTRACTS_VERSION } from '../../contracts/version.js';
import type { JournalMetric } from '../../contracts/metrics.js';
import type { ServiceMap } from '../../contracts/services.js';
import type { JournalCatalog } from '../journal-catalog.js';
import type { JournalCatalogEntry } from '../../ui/journal-catalog.js';
import { summarizeJournal } from '../../ui/journal-catalog.js';
import { currentWindow } from '../../ui/dom/dom-types.js';
import { mountJournalsWindow, type JournalsViewModel } from '../../ui/dom/journals-window.js';

interface JournalsArgs {
  services: ServiceMap;
  catalog: JournalCatalog;
  /** 本地期刊记录的删除能力（由装配层接到存储后端）。 */
  journalMaintenance?: {
    remove(journalKey: string): Promise<boolean>;
    clear(onProgress?: (done: number, total: number) => void): Promise<number>;
  };
  /** 把期刊加入 / 移出 Top 名单（名单改动后由装配层同步期刊信息的 Top 标识）。 */
  journalTopList?: {
    set(title: string, inList: boolean): Promise<{ added: number; updated: number }>;
  };
  createContext?: (
    jobId: string,
    signal: AbortSignal,
    onProgress: (update: Partial<JobProgress>) => void,
  ) => JobContext;
}

const args = (currentWindow()?.arguments?.[0] as JournalsArgs | undefined) ?? null;
const win = currentWindow();
const doc = win?.document ?? null;
const status = doc?.getElementById('config-status') ?? null;

if (!args?.services || !args.catalog || !doc) {
  if (status) status.textContent = '缺少服务参数，请从「设置 → 论文补全 → 期刊信息」打开。';
} else {
  const { services, catalog } = args;
  const now = (): string => new Date().toISOString();

  const model: JournalsViewModel = {
    entries: [],
    statusLine: '正在载入期刊列表…',
    busy: false,
    progress: { completed: 0, total: 0 },
  };

  let controller: AbortController | null = null;
  let jobCounter = 0;
  /** 上一次操作的结果，直接显示在状态行（不累成日志）。 */
  let lastNote: string | null = null;
  let currentJournal: string | null = null;
  /** 一键清除进行中：状态行改说「正在清除」，且「停止」不可用（这是不可中断的批量删除）。 */
  let clearing = false;

  const view = mountJournalsWindow({
    doc,
    onReload: () => {
      if (model.busy) return;
      void load();
    },
    onFillMissing: () => { if (!model.busy) void updateAll(false); },
    onUpdateAll: () => {
      if (model.busy) return;
      void updateAll();
    },
    onCancel: () => {
      if (!controller) return;
      controller.abort();
      lastNote = '正在停止更新…';
      draw();
    },
    // 删除单个期刊：只删本地记录，条目字段不动。
    onRemove: (entry) => {
      if (model.busy || !args.journalMaintenance) return;
      void (async () => {
        try {
          const removed = await args.journalMaintenance!.remove(entry.journalKey);
          lastNote = removed ? `已从期刊列表删除「${entry.title ?? entry.journalKey}」` : '没有找到该期刊的本地记录';
        } catch (error) {
          lastNote = `删除失败：${error instanceof Error ? error.message : String(error)}`;
        }
        await load();
      })();
    },
    // 一键清除：确认框在窗口里弹出（见 CLEAR_JOURNALS_CONFIRM），进度走右上角的进度条。
    onClearAll: () => {
      if (model.busy || !args.journalMaintenance) return;
      const maintenance = args.journalMaintenance;
      void (async () => {
        clearing = true;
        model.busy = true;
        model.cancellable = false;
        model.progress = { completed: 0, total: model.entries.length };
        lastNote = null;
        draw();
        try {
          const cleared = await maintenance.clear((done, total) => {
            model.progress = { completed: done, total };
            draw();
          });
          lastNote = `已删除全部期刊条目（${cleared} 条本地记录）`;
        } catch (error) {
          lastNote = `清除失败：${error instanceof Error ? error.message : String(error)}`;
        } finally {
          clearing = false;
          model.busy = false;
          model.cancellable = true;
          draw();
        }
        await load();
      })();
    },
    // 加入 / 移出 Top：改名单后立即同步期刊信息的 Top 标识，然后重新载入列表。
    onToggleTop: (entry, inList) => {
      if (model.busy || !args.journalTopList) return;
      const title = entry.title ?? entry.journalKey;
      void (async () => {
        try {
          await args.journalTopList!.set(title, inList);
          lastNote = inList ? `已把「${title}」加入 Top 名单` : `已把「${title}」移出 Top 名单`;
        } catch (error) {
          lastNote = `${inList ? '加入' : '移出'} Top 失败：${error instanceof Error ? error.message : String(error)}`;
        }
        await load();
      })();
    },
    confirm: (message) => win?.confirm?.(message) ?? false,
  });

  function draw(): void {
    model.statusLine = statusLine();
    view.render(model);
  }

  function statusLine(): string {
    if (clearing) return `正在清除 ${model.progress.completed}/${model.progress.total} 个期刊记录…`;
    if (model.busy) return `正在更新 ${model.progress.completed}/${model.progress.total} 个期刊…${currentJournal ? ` ${currentJournal}` : ''}`;
    const note = lastNote ? ` · ${lastNote}` : '';
    if (!model.entries.length) return `还没有收录期刊。${note}`;
    return `已收录 ${model.entries.length} 个期刊${note}`;
  }

  function makeContext(jobId: string, signal: AbortSignal): JobContext {
    const onProgress = (update: Partial<JobProgress>): void => {
      model.progress = {
        completed: update.completed ?? model.progress.completed,
        total: update.total ?? model.progress.total,
      };
      draw();
    };
    if (args!.createContext) return args!.createContext(jobId, signal, onProgress);
    return {
      jobId,
      signal,
      logger: { debug() {}, info() {}, warn() {}, error() {}, child() { return this; } } as never,
      now,
      reportProgress: onProgress,
    };
  }

  currentWindow()?.addEventListener?.('focus', () => { if (!model.busy) void load(); });
  async function load(): Promise<void> {
    model.statusLine = '正在载入期刊列表…';
    draw();
    try {
      const settings = await services.settings?.readModule('metrics').catch(() => null);
      model.metricTemplate = settings?.fields.find(field => field.field === 'partition')?.template ?? null;
      model.entries = await catalog.list();
    } catch (error) {
      lastNote = `载入失败：${error instanceof Error ? error.message : String(error)}`;
    }
    draw();
  }

  /** 逐期刊重新查询指标并写回；已取消则不再发起新请求。 */
  async function updateAll(forceRefresh = true): Promise<void> {
    const targets: JournalCatalogEntry[] = forceRefresh ? [...model.entries] : model.entries.filter(entry => missingJournalSystems(entry.systemMetrics ?? []).length > 0 || entry.top === null);
    if (!targets.length) { lastNote = '没有缺失的期刊信息'; draw(); return; }
    controller = new AbortController();
    const signal = controller.signal;
    jobCounter += 1;
    const ctx = makeContext(`pe-ui-journals-${jobCounter}`, signal);
    model.busy = true;
    model.progress = { completed: 0, total: targets.length };
    lastNote = null;
    draw();

    let updated = 0;
    let empty = 0;
    let failed = 0;
    let lastFailure: string | null = null;
    let partial = 0;
    let lastMissing: string | null = null;

    for (const [index, entry] of targets.entries()) {
      if (signal.aborted) break;
      currentJournal = entry.title ?? entry.journalKey;
      draw();
      const journal = {
        issn: entry.issn,
        issnL: entry.issnL,
        title: entry.title,
        aliases: [...entry.aliases],
      };
      try {
        const needed = missingJournalSystems(entry.systemMetrics ?? []);
        const columnSelection = createFieldSelection({ abstract: false, fulltext: false, citations: false, affiliation: false, metrics: true, columns: { top: entry.top === null, impactFactor: needed.includes('jif'), quartile: needed.some(system => system !== 'jif') } });
        const queryContext = forceRefresh ? ctx : { ...ctx, paperEnricherColumns: columnSelection } as JobContext;
        const result = await services.metrics.lookupJournal(journal, [], queryContext, { forceRefresh, ...(forceRefresh ? {} : { systems: needed }) });
        if (signal.aborted) break;
        const incoming = result.value ?? [];
        const metrics: JournalMetric[] = forceRefresh ? incoming : mergeJournalMetrics(entry.systemMetrics ?? [], incoming.filter(metric => needed.includes(metric.system) || (entry.top === null && metric.system === 'other')).map(metric => entry.top === null ? metric : { ...metric, topJournal: entry.top }));
        if (result.status === 'failed') {
          failed += 1;
          lastFailure = `${entry.title ?? entry.journalKey}：查询失败（${result.error?.message ?? '未知原因'}）`;
        } else if (!metrics.length) {
          empty += 1;
        } else {
          const write = await services.storage.writeMetrics(
            { journalKey: entry.journalKey, journal, metrics, schemaVersion: CONTRACTS_VERSION },
            ctx,
          );
          if (!write.value || !['written', 'skipped'].includes(write.value.status)) throw new Error(write.error?.message ?? write.value?.reason ?? '期刊保存失败');
          updated += 1;
          if (result.status === 'partial') { partial += 1; lastMissing = result.note; }
        }
        const refreshed = await catalog.read(journal);
        if (refreshed) model.entries = model.entries.map(value => value.journalKey === entry.journalKey
          ? summarizeJournal(refreshed.journalKey, refreshed.metrics, refreshed.journal) : value);
      } catch (error) {
        failed += 1;
        lastFailure = `${entry.title ?? entry.journalKey}：${error instanceof Error ? error.message : String(error)}`;
      }
      model.progress = { completed: index + 1, total: targets.length };
      draw();
      // 缓存命中只有微任务；定期让出事件循环以刷新界面并响应停止。
      if ((index + 1) % 10 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }

    controller = null;
    currentJournal = null;
    model.busy = false;
    const summary = `${signal.aborted ? '已停止' : '更新完成'}：更新 ${updated}（其中指标待补 ${partial}），无数据 ${empty}，失败 ${failed}`;
    lastNote = lastFailure && failed > 0 ? `${summary}（最近失败：${lastFailure}）` : lastMissing ? `${summary}（${lastMissing.slice(0, 200)}）` : summary;
    await load();
  }

  void load();
}
