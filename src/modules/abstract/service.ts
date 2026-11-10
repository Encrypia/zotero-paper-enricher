import {
  MIN_ABSTRACT_CHARACTERS,
  createAbstractCandidate,
  type AbstractResult,
  type KeywordResult,
} from '../../contracts/abstract.js';
import { toProviderError } from '../../contracts/errors.js';
import { createEvidence, fieldLocator } from '../../contracts/evidence.js';
import { hasStrongIdentifier, type WorkIdentity } from '../../contracts/identity.js';
import type { HttpClient } from '../../contracts/http.js';
import type { JobContext } from '../../contracts/jobs.js';
import {
  cancelled,
  failed,
  notFound,
  notRequested,
  succeeded,
  type ProviderAttempt,
  type ProviderResult,
} from '../../contracts/results.js';
import type { CustomHttpSource, ProviderSetting, SettingsStore } from '../../contracts/settings.js';
import type { StoredAbstract } from '../../contracts/storage.js';
import { TaskCancelledError } from '../../core/cancellation.js';
import type {
  AbstractReader,
  CredentialResolver,
  CustomSourceRegistry,
  DoiTranslator,
  PdfTextSource,
  RetryOptions,
} from './deps.js';
import {
  createProviderSkipList,
  ProviderRequestError,
  unsupportedError,
  type ProviderSkipList,
} from './http.js';
import { asString } from './json.js';
import { createKeywordFetcher } from './keywords.js';
import { createCustomAbstractProvider } from './providers/custom-http.js';
import { findBuiltinProvider } from './providers/index.js';
import { providerProvenance, type AbstractProvider } from './providers/types.js';
import { defaultAbstractProviders, resolveFieldProviders } from './settings.js';

export interface AbstractServiceOptions {
  http: HttpClient;
  /** 用户设置（来源开关与顺序）；缺省时使用 0.1.6 的 9 个来源顺序。 */
  settings?: SettingsStore | null;
  /** storage 的只读能力：用于「已有摘要不覆盖」。 */
  storage?: AbstractReader | null;
  customSources?: CustomSourceRegistry | null;
  resolveCredential?: CredentialResolver | null;
  pdfText?: PdfTextSource | null;
  doiTranslator?: DoiTranslator | null;
  skipList?: ProviderSkipList;
  retry?: RetryOptions;
}

export interface FindAbstractOptions {
  /**
   * 调用方已知的 abstractNote 当前值。
   * 不传时（undefined）由 storage 读取；传 null 表示明确知道当前为空。
   */
  currentAbstract?: string | null;
}

interface ProviderRun {
  provider: AbstractProvider;
  setting: ProviderSetting;
  custom: CustomHttpSource | null;
}

function elapsedMs(startedAt: number): number {
  return Math.max(0, Date.now() - startedAt);
}

function reviewReasonFor(identity: WorkIdentity, matchedByTitleOnly: boolean): string | null {
  if (matchedByTitleOnly) return '来源仅按题名命中，无法核对 DOI，需人工复核后写入';
  if (!hasStrongIdentifier(identity)) return '条目没有 DOI/PMID 等强标识符，摘要需人工复核后写入';
  return null;
}

export function createAbstractService(options: AbstractServiceOptions) {
  const skipList = options.skipList ?? createProviderSkipList();
  const retry: RetryOptions = options.retry ?? {};

  async function readCurrentAbstract(identity: WorkIdentity, ctx: JobContext): Promise<string | null> {
    if (!options.storage || !identity.item) return null;
    try {
      const result: ProviderResult<StoredAbstract> = await options.storage.readAbstract(identity.item, ctx);
      return result.value ? asString(result.value.text) : null;
    } catch {
      // 读不到就当未知：候选仍要经 storage 的写入前比对，不会覆盖用户内容。
      return null;
    }
  }

  async function buildProviderRuns(ctx: JobContext): Promise<ProviderRun[]> {
    const resolved = await resolveFieldProviders(options.settings ?? null, 'abstract', defaultAbstractProviders);
    if (!resolved.enabled) return [];
    let customSources: CustomHttpSource[] = [];
    if (options.customSources) {
      try {
        customSources = [...(await options.customSources.list('abstract'))];
      } catch {
        customSources = [];
      }
    }
    const runs: ProviderRun[] = [];
    for (const setting of resolved.providers) {
      const builtin = findBuiltinProvider(setting.id);
      if (builtin) {
        runs.push({ provider: builtin, setting, custom: null });
        continue;
      }
      const custom = customSources.find((source) => source.id === setting.id) ?? null;
      if (!custom) {
        ctx.logger.warn('自定义来源缺少配置，已跳过', { provider: setting.id });
        continue;
      }
      runs.push({ provider: createCustomAbstractProvider(custom), setting, custom });
    }
    return runs;
  }

  async function credentialFor(run: ProviderRun): Promise<string | null> {
    const ref = run.custom?.credentialRef ?? run.setting.credentialRef;
    if (!ref || !options.resolveCredential) return null;
    try {
      return await options.resolveCredential(ref);
    } catch {
      return null;
    }
  }

  return {
    /** 作者关键词：独立于摘要查询，只用带关键词的来源（OpenAlex / Europe PMC）。 */
    async findKeywords(identity: WorkIdentity, ctx: JobContext): Promise<KeywordResult> {
      return createKeywordFetcher({ http: options.http, retry, now: () => ctx.now() }).findKeywords(identity, ctx);
    },

    async findAbstract(
      identity: WorkIdentity,
      ctx: JobContext,
      findOptions: FindAbstractOptions = {},
    ): Promise<AbstractResult> {
      const attempts: ProviderAttempt[] = [];
      const notes: string[] = [];
      if (ctx.signal.aborted) return cancelled(attempts);

      const runs = await buildProviderRuns(ctx);
      if (!runs.length) return notRequested(attempts);

      // 只填空值：已有摘要时一次请求都不发。
      const current =
        findOptions.currentAbstract === undefined
          ? await readCurrentAbstract(identity, ctx)
          : findOptions.currentAbstract;
      if (current && current.trim()) {
        return notFound(attempts, `条目已有摘要（${current.trim().length} 字符），已保留原值，未发起抓取`);
      }

      for (const run of runs) {
        if (ctx.signal.aborted) return cancelled(attempts);
        const providerId = run.setting.id;

        if (skipList.isSkipped(ctx.jobId, providerId)) {
          attempts.push({
            provider: providerId,
            status: 'not_requested',
            error: unsupportedError(
              providerId,
              skipList.reasonFor(ctx.jobId, providerId) ?? '本批次已跳过该来源',
            ),
            durationMs: null,
          });
          continue;
        }

        const startedAt = Date.now();
        try {
          const outcome = await run.provider.find({
            identity,
            ctx,
            http: options.http,
            setting: run.setting,
            custom: run.custom,
            credential: await credentialFor(run),
            retry,
            pdfText: options.pdfText ?? null,
            doiTranslator: options.doiTranslator ?? null,
          });

          if (outcome.status === 'skipped') {
            attempts.push({
              provider: providerId,
              status: 'not_requested',
              error: unsupportedError(providerId, outcome.reason),
              durationMs: elapsedMs(startedAt),
            });
            continue;
          }
          if (outcome.status === 'not_found') {
            attempts.push({
              provider: providerId,
              status: 'not_found',
              error: null,
              durationMs: elapsedMs(startedAt),
            });
            notes.push(...outcome.notes);
            continue;
          }

          const characters = outcome.text.trim().length;
          if (characters < MIN_ABSTRACT_CHARACTERS) {
            attempts.push({
              provider: providerId,
              status: 'not_found',
              error: null,
              durationMs: elapsedMs(startedAt),
            });
            notes.push(`${run.setting.label} 摘要过短（${characters} 字符）`);
            continue;
          }

          attempts.push({ provider: providerId, status: 'success', error: null, durationMs: elapsedMs(startedAt) });
          const matchedByTitleOnly = outcome.matchedByTitleOnly || !hasStrongIdentifier(identity);
          const reviewReason = reviewReasonFor(identity, matchedByTitleOnly);
          const provenance = providerProvenance(
            providerId,
            outcome.sourceUrl,
            outcome.method,
            ctx,
            outcome.notes.length ? outcome.notes.join('；') : null,
          );
          const candidate = createAbstractCandidate({
            identity,
            kind: 'original',
            text: outcome.text,
            provenance,
            evidence: [
              createEvidence(
                `abstract-${providerId}-1`,
                providerId === 'local_pdf' ? 'fulltext' : 'provider',
                outcome.locator ?? fieldLocator('abstract'),
                outcome.text,
              ),
            ],
            needsReview: reviewReason !== null,
            reviewReason,
            attempts: [...attempts],
          });
          if (outcome.notes.length) ctx.logger.info('摘要来源补充说明', { provider: providerId, notes: outcome.notes });
          return succeeded(candidate, provenance, attempts);
        } catch (error) {
          if (error instanceof TaskCancelledError || ctx.signal.aborted) return cancelled(attempts);
          const providerError =
            error instanceof ProviderRequestError ? error.providerError : toProviderError(error, providerId);
          attempts.push({
            provider: providerId,
            status: 'failed',
            error: providerError,
            durationMs: elapsedMs(startedAt),
          });
          if (providerError.skipProviderForJob) {
            skipList.skip(ctx.jobId, providerId, providerError.message);
          }
          notes.push(`${run.setting.label}：${providerError.message}`);
          ctx.logger.warn('摘要来源失败', { provider: providerId, code: providerError.code });
        }
      }

      const hardFailures = attempts.filter((attempt) => attempt.status === 'failed');
      const definitive = attempts.filter((attempt) => attempt.status === 'not_found');
      const ran = attempts.some((attempt) => attempt.status !== 'not_requested');
      if (!ran) return notRequested(attempts);
      if (hardFailures.length && !definitive.length) {
        const firstError = hardFailures[0]?.error;
        if (firstError) return failed(firstError, attempts);
      }
      return notFound(attempts, notes.length ? `未找到原文摘要：${notes.join('；')}` : '未找到原文摘要');
    },
  };
}
