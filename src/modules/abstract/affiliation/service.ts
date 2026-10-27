import {
  createWorkAffiliation,
  dedupeAffiliations,
  type AffiliationRecord,
  type AffiliationResult,
  type WorkAffiliation,
} from '../../../contracts/affiliation.js';
import { createProviderError, toProviderError } from '../../../contracts/errors.js';
import type { Evidence } from '../../../contracts/evidence.js';
import { createEvidence, fieldLocator } from '../../../contracts/evidence.js';
import type { HttpClient } from '../../../contracts/http.js';
import type { ItemRef, WorkIdentity } from '../../../contracts/identity.js';
import type { JobContext } from '../../../contracts/jobs.js';
import {
  cancelled,
  failed,
  notFound,
  notRequested,
  partial,
  succeeded,
  type ProviderAttempt,
} from '../../../contracts/results.js';
import type { CustomHttpSource, SettingsStore } from '../../../contracts/settings.js';
import { TaskCancelledError } from '../../../core/cancellation.js';
import {
  createMemoryAffiliationStore,
  type AffiliationStore,
  type CredentialResolver,
  type CustomSourceRegistry,
  type PdfTextSource,
  type RetryOptions,
} from '../deps.js';
import {
  createProviderSkipList,
  ProviderRequestError,
  unsupportedError,
  type ProviderSkipList,
} from '../http.js';
import { providerProvenance } from '../providers/types.js';
import { defaultAffiliationProviders, resolveFieldProviders } from '../settings.js';
import { createCustomAffiliationProvider, findAffiliationProvider } from './providers.js';

export interface AffiliationServiceOptions {
  http: HttpClient;
  settings?: SettingsStore | null;
  /** 手动编辑结果的持久化；缺省用内存实现，12 可换成 storage。 */
  store?: AffiliationStore;
  pdfText?: PdfTextSource | null;
  customSources?: CustomSourceRegistry | null;
  resolveCredential?: CredentialResolver | null;
  retry?: RetryOptions;
  skipList?: ProviderSkipList;
}

export interface FindAffiliationOptions {
  /** 用户主动要求重新抓取时传 true；默认尊重 manualEdited 不覆盖。 */
  ignoreManual?: boolean;
}

/** 国家列表取代码优先，缺代码时退回来源国名；按首次出现顺序去重。 */
export function countriesOf(records: readonly AffiliationRecord[]): string[] {
  const seen = new Set<string>();
  const countries: string[] = [];
  for (const record of records) {
    const value = record.countryCode ?? record.countryName;
    if (!value) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    countries.push(value);
  }
  return countries;
}

function manualProvenance(ctx: JobContext, note: string) {
  return providerProvenance('manual', null, 'manual-edit', ctx, note);
}

export function createAffiliationService(options: AffiliationServiceOptions) {
  const store = options.store ?? createMemoryAffiliationStore();
  const skipList = options.skipList ?? createProviderSkipList();
  const retry: RetryOptions = options.retry ?? {};

  return {
    async findAffiliation(
      identity: WorkIdentity,
      ctx: JobContext,
      findOptions: FindAffiliationOptions = {},
    ): Promise<AffiliationResult> {
      const attempts: ProviderAttempt[] = [];
      const notes: string[] = [];
      if (ctx.signal.aborted) return cancelled(attempts);

      // 手动编辑优先：除非显式要求重抓，否则直接返回用户保存的内容。
      if (identity.item && !findOptions.ignoreManual) {
        let stored: WorkAffiliation | null = null;
        try {
          stored = await store.read(identity.item, ctx);
        } catch {
          stored = null;
        }
        if (stored?.manualEdited) {
          const provenance =
            stored.institutions[0]?.provenance ??
            manualProvenance(ctx, '使用用户手动保存的机构，未重新抓取');
          return succeeded(stored, provenance, attempts);
        }
      }

      const resolved = await resolveFieldProviders(options.settings ?? null, 'affiliation', defaultAffiliationProviders);
      if (!resolved.enabled || !resolved.providers.length) return notRequested(attempts);

      const records: AffiliationRecord[] = [];
      const evidence: Evidence[] = [];
      let customSources: CustomHttpSource[] = [];
      if (options.customSources) {
        try {
          customSources = [...(await options.customSources.list('affiliation'))];
        } catch {
          customSources = [];
        }
      }

      for (const setting of resolved.providers) {
        if (ctx.signal.aborted) return cancelled(attempts);
        const providerId = setting.id;
        if (skipList.isSkipped(ctx.jobId, providerId)) {
          attempts.push({
            provider: providerId,
            status: 'not_requested',
            error: unsupportedError(providerId, skipList.reasonFor(ctx.jobId, providerId) ?? '本批次已跳过该来源'),
            durationMs: null,
          });
          continue;
        }
        const custom = customSources.find((source) => source.id === providerId) ?? null;
        const provider = findAffiliationProvider(providerId) ?? (custom ? createCustomAffiliationProvider(custom) : null);
        if (!provider) {
          attempts.push({
            provider: providerId,
            status: 'failed',
            error: unsupportedError(providerId, '机构抓取不支持该来源'),
            durationMs: null,
          });
          notes.push(`${setting.label}：不支持机构抓取`);
          continue;
        }
        const credentialRef = custom?.credentialRef ?? setting.credentialRef;
        let credential: string | null = null;
        if (credentialRef && options.resolveCredential) {
          try {
            credential = await options.resolveCredential(credentialRef);
          } catch {
            credential = null;
          }
        }
        const startedAt = Date.now();
        try {
          const outcome = await provider.find({
            identity,
            ctx,
            http: options.http,
            retry,
            pdfText: options.pdfText ?? null,
            setting,
            custom,
            credential,
          });
          const durationMs = Math.max(0, Date.now() - startedAt);
          if (outcome.status === 'skipped') {
            attempts.push({
              provider: providerId,
              status: 'not_requested',
              error: unsupportedError(providerId, outcome.reason),
              durationMs,
            });
            continue;
          }
          if (outcome.status === 'not_found') {
            attempts.push({ provider: providerId, status: 'not_found', error: null, durationMs });
            notes.push(`${setting.label}：${outcome.notes.join('；')}`);
            continue;
          }
          attempts.push({ provider: providerId, status: 'success', error: null, durationMs });
          records.push(...outcome.records);
          outcome.records.forEach((record, index) => {
            evidence.push(
              createEvidence(
                `affiliation-${providerId}-${index + 1}`,
                'metadata',
                fieldLocator('affiliation'),
                record.rawText ?? record.institutionName,
              ),
            );
          });
          if (outcome.notes.length) notes.push(...outcome.notes);
        } catch (error) {
          if (error instanceof TaskCancelledError || ctx.signal.aborted) return cancelled(attempts);
          const providerError =
            error instanceof ProviderRequestError ? error.providerError : toProviderError(error, providerId);
          attempts.push({
            provider: providerId,
            status: 'failed',
            error: providerError,
            durationMs: Math.max(0, Date.now() - startedAt),
          });
          if (providerError.skipProviderForJob) skipList.skip(ctx.jobId, providerId, providerError.message);
          notes.push(`${setting.label}：${providerError.message}`);
          ctx.logger.warn('机构来源失败', { provider: providerId, code: providerError.code });
        }
      }

      const institutions = dedupeAffiliations(records);
      if (!institutions.length) {
        const hardFailures = attempts.filter((attempt) => attempt.status === 'failed');
        const definitive = attempts.filter((attempt) => attempt.status === 'not_found');
        if (!attempts.some((attempt) => attempt.status !== 'not_requested')) return notRequested(attempts);
        if (hardFailures.length && !definitive.length) {
          const firstError = hardFailures[0]?.error;
          if (firstError) return failed(firstError, attempts);
        }
        return notFound(attempts, notes.length ? `未找到机构信息：${notes.join('；')}` : '未找到机构信息');
      }

      const affiliation = createWorkAffiliation({
        institutions,
        countries: countriesOf(institutions),
        evidence,
        manualEdited: false,
      });
      const provenance = institutions[0]?.provenance ?? manualProvenance(ctx, '机构来源未提供 provenance');
      const hardFailures = attempts.filter((attempt) => attempt.status === 'failed');
      if (hardFailures.length) {
        return partial(
          affiliation,
          provenance,
          `部分来源失败，机构可能有遗漏：${notes.join('；')}`,
          attempts,
        );
      }
      return succeeded(affiliation, provenance, attempts);
    },

    async saveManualAffiliation(
      item: ItemRef,
      affiliation: WorkAffiliation,
      ctx: JobContext,
    ): Promise<AffiliationResult> {
      const provenance = manualProvenance(ctx, '用户手动编辑机构与国家');
      const cleaned = affiliation.institutions
        .map((record) => ({ ...record, institutionName: record.institutionName.trim(), provenance: record.provenance ?? provenance }))
        .filter((record) => record.institutionName.length > 0);
      const institutions = dedupeAffiliations(cleaned);
      if (!institutions.length) {
        return failed(createProviderError({ message: '机构列表为空，未保存', provider: 'manual' }), []);
      }
      const countries = [
        ...new Set([
          ...affiliation.countries.map((value) => value.trim()).filter(Boolean),
          ...countriesOf(institutions),
        ]),
      ];
      const saved = createWorkAffiliation({
        institutions,
        countries,
        evidence: affiliation.evidence,
        manualEdited: true,
      });
      try {
        await store.write(item, saved, ctx);
      } catch (error) {
        return failed(
          createProviderError({ message: `手动机构保存失败：${String(error)}`, provider: 'manual' }),
          [],
        );
      }
      return succeeded(saved, provenance, []);
    },
  };
}
