import { createProviderError } from '../../../contracts/errors.js';
import {
  isSuccessStatus,
  type HttpClient,
  type HttpResponse,
} from '../../../contracts/http.js';
import type { JournalIdentity } from '../../../contracts/identity.js';
import type { MetricMatchEvidence } from '../../../contracts/metrics.js';
import { createProvenance, type Provenance } from '../../../contracts/provenance.js';
import {
  extractByPath,
  fillUrlTemplate,
  validateCustomHttpSource,
  type CustomHttpSource,
} from '../../../contracts/settings.js';
import { formatIssnLoose, matchJournal, normalizeJournalTitle } from '../match.js';
import { identityMismatchError, invalidResponseError } from '../provider-errors.js';
import { rowsFromJsonPayload, type MetricRow } from '../table.js';
import type { MetricDraft, MetricsLookupRequest, MetricsProvider, ProviderAvailability, ProviderLookupOutcome } from '../types.js';

/**
 * 自定义指标端点（仅 https）。
 *
 * 复用 `CustomHttpSource` + `HttpClient`，不直接访问网络：
 * - 端点、超时、响应字段路径全部来自用户配置；
 * - 凭据只通过 `$credential` 占位替换，不写日志、不进错误消息；
 * - 响应必须符合指标表结构，且返回的 ISSN 与查询期刊冲突时拒绝该行。
 */
export interface CustomMetricsProviderOptions {
  source: CustomHttpSource;
  client: HttpClient;
  /** 从安全存储取出的凭据；只用于替换 `$credential`。 */
  credential?: string | null;
  providerId?: string;
  label?: string;
  methodLabel?: string;
}

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function usesCredential(source: CustomHttpSource): boolean {
  if (source.credentialRef !== null && source.credentialRef !== undefined) return true;
  return Object.values(source.headers ?? {}).some((value) => value.includes('$credential'));
}

function applyCredential(headers: Record<string, string> | undefined, credential: string | null): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    result[key] = value.split('$credential').join(credential ?? '');
  }
  return result;
}

function requestedEvidence(journal: JournalIdentity): MetricMatchEvidence {
  const issn = formatIssnLoose(journal.issn) ?? formatIssnLoose(journal.issnL);
  if (issn) return { matchedBy: 'issn', confidence: 0.95, matchedValue: issn };
  return { matchedBy: 'title', confidence: 0.7, matchedValue: normalizeJournalTitle(journal.title) };
}

function journalOfRow(row: MetricRow, request: MetricsLookupRequest): JournalIdentity {
  return {
    issn: row.issn ?? formatIssnLoose(request.journal.issn),
    issnL: row.issnL ?? formatIssnLoose(request.journal.issnL),
    title: row.title ?? request.journal.title,
    aliases: [...row.aliases],
  };
}

export function createCustomMetricsProvider(options: CustomMetricsProviderOptions): MetricsProvider {
  const providerId = options.providerId ?? options.source.id;
  const label = options.label ?? options.source.label;
  const method = options.methodLabel ?? 'custom_http';

  const availability = (): ProviderAvailability => {
    if (!options.source.enabled) return { available: false, reason: '来源已停用' };
    const issues = validateCustomHttpSource(options.source);
    if (issues.length) return { available: false, reason: `配置无效：${issues.join('；')}` };
    if (usesCredential(options.source) && !options.credential) {
      return { available: false, reason: '缺少凭据（credentialRef），不会发起请求' };
    }
    return { available: true, reason: null };
  };

  return {
    id: providerId,
    label,
    kind: 'custom',
    availability,
    async lookup(request: MetricsLookupRequest): Promise<ProviderLookupOutcome> {
      const state = availability();
      if (!state.available) {
        return { status: 'skipped', drafts: [], error: null, note: state.reason };
      }
      if (request.ctx.signal.aborted) {
        return { status: 'skipped', drafts: [], error: null, note: '已取消，未发起请求' };
      }

      const filled = fillUrlTemplate(options.source.urlTemplate, {
        issn: formatIssnLoose(request.journal.issn) ?? formatIssnLoose(request.journal.issnL),
        title: request.journal.title,
        year: request.years.length ? String(Math.max(...request.years)) : null,
      });
      if (filled.missing.length) {
        return {
          status: 'skipped',
          drafts: [],
          error: null,
          note: `URL 模板占位符缺少对应值：${filled.missing.map((name) => `{${name}}`).join('、')}`,
        };
      }

      let response: HttpResponse;
      try {
        response = await options.client.request(filled.url, {
          method: options.source.method,
          headers: applyCredential(options.source.headers, options.credential ?? null),
          timeoutMs: options.source.timeoutMs,
          signal: request.ctx.signal,
          maxBytes: MAX_RESPONSE_BYTES,
        });
      } catch (error) {
        if (request.ctx.signal.aborted) {
          return { status: 'skipped', drafts: [], error: null, note: '请求已取消' };
        }
        const message = error instanceof Error ? error.message : '请求失败';
        return { status: 'failed', drafts: [], error: createProviderError({ message, provider: providerId }), note: null };
      }

      if (!isSuccessStatus(response.status)) {
        return {
          status: 'failed',
          drafts: [],
          error: createProviderError({
            status: response.status,
            message: `HTTP ${response.status}`,
            provider: providerId,
          }),
          note: null,
        };
      }

      let payload: unknown;
      try {
        payload = JSON.parse(response.body);
      } catch {
        return {
          status: 'failed',
          drafts: [],
          error: invalidResponseError(providerId, '响应不是合法 JSON'),
          note: null,
        };
      }

      const extracted = extractByPath(payload, options.source.responsePath);
      if (extracted === undefined) {
        return {
          status: 'failed',
          drafts: [],
          error: invalidResponseError(providerId, `响应缺少字段路径：${options.source.responsePath}`),
          note: null,
        };
      }
      if (extracted === null) {
        return { status: 'empty', drafts: [], error: null, note: '来源返回空值，没有指标记录' };
      }

      const parsed = rowsFromJsonPayload(extracted);
      if (!parsed.rows.length) {
        const reason = parsed.issues[0]?.message ?? '响应结构不符合指标表格式';
        return {
          status: 'failed',
          drafts: [],
          error: invalidResponseError(providerId, reason),
          note: parsed.issues.length ? `共 ${parsed.issues.length} 处结构问题` : null,
        };
      }

      const provenance: Provenance = createProvenance({
        provider: providerId,
        sourceUrl: response.url,
        fetchedAt: request.ctx.now(),
        method,
        note: null,
      });

      const drafts: MetricDraft[] = [];
      let rejected = 0;
      for (const row of parsed.rows) {
        const outcome = matchJournal(request.journal, row);
        if (outcome.kind === 'conflict') {
          rejected += 1;
          continue;
        }
        const evidence = outcome.kind === 'matched' ? outcome.match.evidence : requestedEvidence(request.journal);
        const uncertain = outcome.kind === 'matched' ? outcome.match.uncertain : true;
        drafts.push({
          journal: journalOfRow(row, request),
          system: row.system,
          metricName: row.metricName,
          metricYear: row.metricYear,
          publishedVersion: row.publishedVersion,
          subject: row.subject,
          value: row.value,
          quartile: row.quartile,
          provenance,
          matchEvidence: evidence,
          uncertain: uncertain || row.metricYear === null,
        });
      }

      if (!drafts.length) {
        return {
          status: 'failed',
          drafts: [],
          error: identityMismatchError(providerId, `来源返回的 ${rejected} 条记录与查询期刊的 ISSN 不一致，已拒绝`),
          note: null,
        };
      }

      const notes: string[] = [];
      if (rejected) notes.push(`${rejected} 条记录的 ISSN 与查询期刊不一致，已拒绝`);
      if (parsed.issues.length) notes.push(`${parsed.issues.length} 条记录不符合指标表格式，已忽略`);
      return { status: 'ok', drafts, error: null, note: notes.length ? notes.join('；') : null };
    },
  };
}
