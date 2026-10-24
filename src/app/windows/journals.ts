import type { JobContext, JobProgress } from '../../contracts/jobs.js';
import { CONTRACTS_VERSION } from '../../contracts/version.js';
import type { JournalMetric } from '../../contracts/metrics.js';
import type { ServiceMap } from '../../contracts/services.js';
import type { JournalCatalog } from '../journal-catalog.js';
import type { JournalCatalogEntry } from '../../ui/journal-catalog.js';
import { currentWindow } from '../../ui/dom/dom-types.js';
import { mountJournalsWindow, type JournalsViewModel } from '../../ui/dom/journals-window.js';

interface JournalsArgs {
  services: ServiceMap;
  catalog: JournalCatalog;
  createContext?: (
    jobId: string,
    signal: AbortSignal,
    onProgress: (update: Partial<JobProgress>) => void,
  ) => JobContext;
}

const args = (currentWindow()?.arguments?.[0] as JournalsArgs | undefined) ?? null;
const doc = currentWindow()?.document ?? null;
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

  const view = mountJournalsWindow({
    doc,
    onReload: () => {
      if (model.busy) return;
      void load();
    },
    onUpdateAll: () => {
      if (model.busy) return;
      void updateAll();
    },
    onCancel: () => {
      controller?.abort();
      lastNote = '正在停止更新…';
      draw();
    },
  });

  function draw(): void {
    model.statusLine = statusLine();
    view.render(model);
  }

  function statusLine(): string {
    if (model.busy) return `正在更新 ${model.progress.completed}/${model.progress.total} 个期刊…`;
    const note = lastNote ? ` · ${lastNote}` : '';
    if (!model.entries.length) return `还没有收录期刊。${note}`;
    return `已收录 ${model.entries.length} 个期刊（补全时优先使用本地缓存）${note}`;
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

  async function load(): Promise<void> {
    model.statusLine = '正在载入期刊列表…';
    draw();
    try {
      model.entries = await catalog.list();
      model.progress = { completed: 0, total: 0 };
    } catch (error) {
      lastNote = `载入失败：${error instanceof Error ? error.message : String(error)}`;
    }
    draw();
  }

  /** 逐期刊重新查询指标并写回；已取消则不再发起新请求。 */
  async function updateAll(): Promise<void> {
    const targets: JournalCatalogEntry[] = [...model.entries];
    if (!targets.length) return;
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
    const currentYear = new Date().getFullYear();

    for (const [index, entry] of targets.entries()) {
      if (signal.aborted) break;
      const years = [...new Set([entry.impactFactorYear, currentYear].filter((year): year is number => year !== null))];
      const journal = {
        issn: entry.issn,
        issnL: entry.issnL,
        title: entry.title,
        aliases: [...entry.aliases],
      };
      try {
        const result = await services.metrics.lookupJournal(journal, years, ctx);
        const metrics: JournalMetric[] = result.value ?? [];
        if (result.status === 'failed') {
          failed += 1;
          lastFailure = `${entry.title ?? entry.journalKey}：查询失败（${result.error?.message ?? '未知原因'}）`;
        } else if (!metrics.length) {
          empty += 1;
        } else {
          await services.storage.writeMetrics(
            { journalKey: entry.journalKey, metrics, schemaVersion: CONTRACTS_VERSION },
            ctx,
          );
          updated += 1;
        }
      } catch (error) {
        failed += 1;
        lastFailure = `${entry.title ?? entry.journalKey}：${error instanceof Error ? error.message : String(error)}`;
      }
      model.progress = { completed: index + 1, total: targets.length };
      draw();
    }

    controller = null;
    model.busy = false;
    const summary = `${signal.aborted ? '已停止' : '更新完成'}：更新 ${updated}，无数据 ${empty}，失败 ${failed}`;
    lastNote = lastFailure && failed > 0 ? `${summary}（最近失败：${lastFailure}）` : summary;
    await load();
  }

  void load();
}
