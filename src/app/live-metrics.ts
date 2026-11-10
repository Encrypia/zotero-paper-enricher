import { selectedMetrics } from '../ui/scan-columns.js';
import { columnEnabled, type FieldSelection } from '../ui/types.js';
import type { JobContext } from '../contracts/jobs.js';
import type { CustomHttpSource, SettingsStore } from '../contracts/settings.js';
import type { HttpClient } from '../contracts/http.js';
import type { MetricsService } from '../contracts/services.js';
import type { StorageService } from '../contracts/storage.js';
import type { JournalMetric } from '../contracts/metrics.js';
import type { JournalCatalog } from './journal-catalog.js';
import { JOURNAL_SYSTEMS, mergeJournalMetrics, missingJournalSystems } from '../contracts/journal-cache.js';
import { createProvenance } from '../contracts/provenance.js';
import { cancelled, failed, notFound, partial, succeeded } from '../contracts/results.js';
import { createCustomMetricsProvider, createMetricsService, type TopResolver, type MetricsProvider } from '../modules/metrics/index.js';

/** 每次读取最新来源/开关/凭据，保存配置后无需重启 Zotero。 */
export function createLiveMetrics(options: {
  sources(field: 'if' | 'partition'): CustomHttpSource[];
  settings: SettingsStore;
  http: HttpClient;
  top: TopResolver;
  resolveCredential(ref: string): Promise<string | null>;
  cache?: JournalCatalog;
  storage?: StorageService;
  fallback?: MetricsProvider;
}): MetricsService {
  return {
    async lookupJournal(journal, _years, ctx, request = {}) {
      if (ctx.signal.aborted) return cancelled();
      if (!journal.title && !journal.issn && !journal.issnL) return notFound([], '没有期刊标识（学位论文等非期刊条目）：不查分区与影响因子');
      const saved = await options.cache?.read(journal);
      const cached = saved?.metrics ?? [];
      const wanted = request.systems ?? JOURNAL_SYSTEMS;
      const needed = request.forceRefresh ? [...wanted] : missingJournalSystems(cached, wanted);
      const settings = await options.settings.readModule('metrics');
      const missing: string[] = [];
      const providers = [];
      for (const field of ['if', 'partition'] as const) {
        if (!needed.some(system => field === 'if' ? system === 'jif' : system !== 'jif' && system !== 'other')) continue;
        const label = field === 'if' ? 'IF' : '分区';
        const config = settings?.fields.find(value => value.field === field);
        if (config?.enabled === false) { missing.push(`${label}抓取已在设置中关闭`); continue; }
        const sources = options.sources(field).filter(source => {
          if (config?.providers.find(value => value.id === source.id)?.enabled === false) return false;
          const label = `${source.id} ${source.label}`.toLowerCase();
          const systems = source.metricSystems ?? (field === 'if' ? ['jif'] : /cas|中科院/.test(label) ? ['cas_major', 'cas_minor'] : /jcr/.test(label) ? ['jcr_quartile'] : ['jcr_quartile', 'cas_major', 'cas_minor']);
          return needed.some(system => systems.includes(system));
        });
        if (!sources.length && !options.fallback) missing.push(`未配置${label}数据源，请在设置中添加可用的自定义指标接口`);
        for (const source of sources) {
          if (ctx.signal.aborted) return cancelled();
          const credential = source.credentialRef ? await options.resolveCredential(source.credentialRef) : null;
          providers.push(createCustomMetricsProvider({ source, client: options.http, credential }));
        }
      }
      let result = providers.length
        ? await createMetricsService({ providers, top: options.top, aggregatorId: 'metrics' }).lookupJournal(journal, [], ctx)
        : notFound<JournalMetric[]>();
      if (options.fallback) {
        const systems = needed.filter(system => {
          if ((result.value ?? []).some(metric => metric.system === system)) return false;
          const field = system === 'jif' ? 'if' : 'partition';
          const config = settings?.fields.find(value => value.field === field);
          return config?.enabled !== false && config?.providers.find(p => p.id === options.fallback!.id)?.enabled !== false;
        });
        if (systems.length) {
          const fallback = options.fallback;
          const supplement = await createMetricsService({ top: options.top, providers: [{ ...fallback, async lookup(request) {
            const outcome = await fallback.lookup(request);
            return { ...outcome, drafts: outcome.drafts.filter(draft => systems.includes(draft.system)) };
          }}]}).lookupJournal(journal, [], ctx);
          if (supplement.status === 'cancelled') return cancelled([...result.attempts, ...supplement.attempts]);
          const combined = [...(result.value ?? []), ...(supplement.value ?? [])];
          result = { ...(supplement.value?.length ? supplement : result), value: combined.length ? combined : null,
            attempts: [...result.attempts, ...supplement.attempts], note: [result.note, supplement.note].filter(Boolean).join('；') || null };
        }
      }
      if (ctx.signal.aborted || result.status === 'cancelled') return cancelled(result.attempts);
      const columnFields = (ctx as JobContext & { paperEnricherColumns?: FieldSelection }).paperEnricherColumns;
      const received = (result.value ?? []).filter(metric => needed.includes(metric.system));
      const incoming = columnFields ? selectedMetrics(received, columnFields) : received;
      let metrics = mergeJournalMetrics(cached, incoming, request.forceRefresh);
      const top = options.top.resolve(journal);
      const provenance = createProvenance({ provider: 'journal-cache', fetchedAt: ctx.now(), method: 'local-cache' });
      if (top.value !== null && (!columnFields || columnEnabled(columnFields, 'top'))) {
        const before = metrics.find(metric => metric.system === 'other' && metric.metricName === 'Top');
        const topMetric: JournalMetric = before && before.topJournal === top.value ? before : {
          journal, system: 'other', metricName: 'Top', metricYear: null, publishedVersion: null, subject: null,
          value: null, quartile: null, topJournal: top.value, provenance: createProvenance({ provider: 'local-top-list', fetchedAt: ctx.now(), method: 'local-list' }),
          matchEvidence: { matchedBy: journal.issn ? 'issn' : 'title', confidence: 1, matchedValue: journal.issn ?? journal.title }, uncertain: false,
        };
        metrics = [...metrics.filter(metric => !(metric.system === 'other' && metric.metricName === 'Top')).map(metric => ({ ...metric, topJournal: top.value })), topMetric];
      }
      // 没有任何指标（也没有 Top 命中）时不落库：否则中文期刊、校内报告这类查不到的刊名
      // 会在「期刊信息」里留下一条空记录，越积越多。
      // 只有本次真的抓到新指标才写回期刊列表；命中缓存时不写入（用户要求：列表只单向查询）。
      if (options.storage && incoming.length && metrics.length && (journal.issn || journal.issnL || journal.title)) {
        const write = await options.storage.writeMetrics({ journalKey: saved?.journalKey ?? journal.issn ?? journal.issnL ?? journal.title!, journal, metrics, schemaVersion: provenance.schemaVersion }, ctx);
        if (write.status === 'cancelled') return cancelled();
        if (write.error) return failed(write.error, result.attempts);
      }
      const remaining = missingJournalSystems(metrics, wanted);
      const note = [...missing, result.error?.message, result.note, ...(remaining.length ? [`缺少指标体系：${remaining.join('、')}`] : []), ...(!providers.length && cached.length ? ['来自本地期刊缓存，未发起远端查询'] : [])].filter(Boolean).join('；');
      if (!metrics.length) return result.status === 'failed' ? result : notFound(result.attempts, note || '未找到期刊指标，已登记期刊身份');
      return remaining.length || result.status === 'failed' ? partial(metrics, provenance, note || '期刊信息尚未齐全', result.attempts) : succeeded(metrics, provenance, result.attempts);
    },
  };
}
