import { createProviderError } from '../../contracts/errors.js';
import type { ProviderError } from '../../contracts/errors.js';
import { createFulltextFileInfo } from '../../contracts/fulltext.js';
import type {
  FulltextCandidate,
  FulltextResult,
  LocatedText,
  LocatedTextResult,
  TextExtractionRequest,
} from '../../contracts/fulltext.js';
import { isSuccessStatus, validateCustomSourceUrl } from '../../contracts/http.js';
import type { HttpClient } from '../../contracts/http.js';
import { itemRefKey } from '../../contracts/identity.js';
import type { WorkIdentity } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import { createProvenance } from '../../contracts/provenance.js';
import type { Provenance, ProvenanceInput } from '../../contracts/provenance.js';
import { cancelled, failed, notFound, notRequested, partial, succeeded } from '../../contracts/results.js';
import type { ProviderAttempt, ProviderResult } from '../../contracts/results.js';
import type { FulltextService } from '../../contracts/services.js';
import { enabledProviders, extractByPath } from '../../contracts/settings.js';
import type { CustomHttpSource, SettingsStore } from '../../contracts/settings.js';
import { isAborted } from '../../core/cancellation.js';
import { errorFromUnknown, moduleProviderError } from './errors.js';
import type { FileFetchResponse, FileFetcher } from './fetcher.js';
import type { FulltextGateway, LocalAttachmentRecord, ResolverMethod } from './gateway.js';
import { inspectLocalAttachments } from './local-attachments.js';
import { isPdfContentType, normalizeContentType, validateFileResponse } from './pdf-validation.js';
import type { FileValidation } from './pdf-validation.js';
import { planProbeTargets } from './providers.js';
import type { CustomProbeTarget, ProbeTarget } from './providers.js';
import { fragmentText, normalizeExtractedText } from './text-location.js';

export const FULLTEXT_MODULE_ID = 'fulltext';

/** 默认 methods 与 0.1.2 一致：显式传 doi/url/oa，不依赖 Zotero 默认值里的 custom。 */
export const DEFAULT_RESOLVER_METHODS: readonly ResolverMethod[] = ['doi', 'url', 'oa'];

export const FULLTEXT_DEFAULTS = {
  timeoutMs: 20_000,
  maxBytes: 20 * 1024 * 1024,
  maxFragments: 40,
  fragmentSize: 1200,
} as const;

export interface FulltextServiceConfig {
  /** 设置存储里的模块 id，默认 'fulltext'。 */
  moduleId?: string;
  timeoutMs?: number;
  maxBytes?: number;
  /** 找到本地 PDF 时探测文本层，用于标记扫描件（默认关闭，避免每次都跑 PDFWorker）。 */
  probeTextLayer?: boolean;
  /** 是否允许网络探测（自定义来源、内置 arXiv/DOI）。 */
  allowNetwork?: boolean;
  /** 是否允许调用 Zotero 原生下载并创建附件；默认关闭，落地由 storage 决定。 */
  allowZoteroAttachmentCreation?: boolean;
  resolverMethods?: readonly ResolverMethod[];
  automaticResolvers?: boolean;
  customSources?: readonly CustomHttpSource[];
  maxFragments?: number;
  fragmentSize?: number;
  /** 是否读取 SettingsStore 的来源开关与顺序；默认 true。 */
  useSettings?: boolean;
  /** 解析自定义来源里 `$credential` 头；未提供时此类来源跳过。 */
  resolveCredentialHeaders?: (source: CustomHttpSource) => Record<string, string> | null;
}

export interface FulltextServiceDeps {
  gateway: FulltextGateway;
  fetcher: FileFetcher;
  http?: HttpClient;
  settings?: SettingsStore;
  config?: FulltextServiceConfig;
}

export interface FulltextServiceHandle extends FulltextService {
  /** 测试与诊断用：当前仍在进行中的探测数。 */
  inflightCount(): number;
}

type ResolvedConfig = Required<
  Omit<FulltextServiceConfig, 'customSources' | 'resolveCredentialHeaders' | 'resolverMethods'>
> & {
  customSources: readonly CustomHttpSource[];
  resolverMethods: readonly ResolverMethod[];
  resolveCredentialHeaders: FulltextServiceConfig['resolveCredentialHeaders'];
};

interface ProbeOutcome {
  attempt: ProviderAttempt;
  candidate: FulltextCandidate | null;
}

function resolveConfig(config: FulltextServiceConfig | undefined): ResolvedConfig {
  return {
    moduleId: config?.moduleId ?? FULLTEXT_MODULE_ID,
    timeoutMs: config?.timeoutMs ?? FULLTEXT_DEFAULTS.timeoutMs,
    maxBytes: config?.maxBytes ?? FULLTEXT_DEFAULTS.maxBytes,
    probeTextLayer: config?.probeTextLayer ?? false,
    allowNetwork: config?.allowNetwork ?? true,
    allowZoteroAttachmentCreation: config?.allowZoteroAttachmentCreation ?? false,
    automaticResolvers: config?.automaticResolvers ?? false,
    maxFragments: config?.maxFragments ?? FULLTEXT_DEFAULTS.maxFragments,
    fragmentSize: config?.fragmentSize ?? FULLTEXT_DEFAULTS.fragmentSize,
    useSettings: config?.useSettings ?? true,
    resolverMethods: config?.resolverMethods ?? DEFAULT_RESOLVER_METHODS,
    customSources: config?.customSources ?? [],
    resolveCredentialHeaders: config?.resolveCredentialHeaders,
  };
}

function uniqueNotes(notes: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const note of notes) {
    const trimmed = note.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function hashUrl(url: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < url.length; index += 1) {
    hash ^= url.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function identityKey(identity: WorkIdentity): string {
  return itemRefKey(identity.item) ?? identity.doi ?? identity.title ?? 'anonymous';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** ctx.now() 必须是 ISO 8601；万一注入的时钟不合法，回退到当前时间而不是抛错。 */
function provenanceAt(ctx: JobContext, input: Omit<ProvenanceInput, 'fetchedAt'>): Provenance {
  const raw = ctx.now();
  const fetchedAt = Number.isFinite(Date.parse(raw)) ? raw : new Date().toISOString();
  return createProvenance({ ...input, fetchedAt });
}

/** PDFWorker 的页数只在正整数时才采信，其余一律 null。 */
function realPageCount(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function attachmentProvenance(record: LocalAttachmentRecord, ctx: JobContext): Provenance {
  return provenanceAt(ctx, {
    provider: 'local_attachment',
    sourceUrl: `zotero://open-pdf/library/items/${record.attachment.itemKey}`,
    method: 'local',
    note: null,
  });
}

function localCandidate(
  identity: WorkIdentity,
  record: LocalAttachmentRecord,
  options: { ocrRequired: boolean; notes: string[] },
  ctx: JobContext,
): FulltextCandidate {
  return {
    identity,
    attachment: record.attachment,
    file: createFulltextFileInfo({
      contentType: normalizeContentType(record.contentType) ?? 'application/pdf',
      // 本地文件大小可由存储层再核对；本模块不读文件，保持 null。
      byteSize: null,
      pageCount: null,
      checksum: null,
      isPdf: true,
    }),
    source: 'local_attachment',
    provenance: attachmentProvenance(record, ctx),
    attachmentRecordOnly: false,
    ocrRequired: options.ocrRequired,
    notes: uniqueNotes(options.notes),
  };
}

function okAttempt(provider: string, status: ProviderAttempt['status'], durationMs: number): ProviderAttempt {
  return { provider, status, error: null, durationMs };
}

function failedAttempt(provider: string, error: ProviderError, durationMs: number): ProviderAttempt {
  return { provider, status: error.code === 'cancelled' ? 'cancelled' : 'failed', error, durationMs };
}

export function createFulltextService(deps: FulltextServiceDeps): FulltextServiceHandle {
  const config = resolveConfig(deps.config);
  /** 单次运行内的并发去重：itemKey + provider + urlHash。 */
  const inflight = new Map<string, Promise<ProbeOutcome>>();

  async function resolveProviderOrder(ctx: JobContext): Promise<{ order: string[] | null; notes: string[] }> {
    if (!config.useSettings || !deps.settings) return { order: [], notes: [] };
    try {
      const module = await deps.settings.readModule(config.moduleId);
      const field = module?.fields.find((entry) => entry.field === 'fulltext');
      if (!field) return { order: [], notes: [] };
      if (!field.enabled) return { order: null, notes: [] };
      return { order: enabledProviders(field).map((provider) => provider.id), notes: [] };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.logger.warn('读取全文字段设置失败，使用默认来源顺序', { error: message });
      return { order: [], notes: ['读取全文设置失败，使用默认来源顺序'] };
    }
  }

  async function findLocalPdf(
    identity: WorkIdentity,
    record: LocalAttachmentRecord,
    inheritedNotes: readonly string[],
    ctx: JobContext,
    attempts: ProviderAttempt[],
  ): Promise<FulltextResult> {
    const notes = [...inheritedNotes];
    let ocrRequired = false;
    if (config.probeTextLayer) {
      try {
        const layer = await deps.gateway.extractPdfText(record.attachment, 1);
        if (!layer || !layer.text.trim()) {
          ocrRequired = true;
          notes.push('本地 PDF 没有可抽取的文本层，需要 OCR；首版未提供 OCR');
        }
      } catch (error) {
        const providerError = errorFromUnknown(error, 'local_attachment', { cancelled: isAborted(ctx.signal) });
        if (providerError.code === 'cancelled') return cancelled<FulltextCandidate>(attempts);
        notes.push('文本层探测失败，未判定是否需要 OCR');
      }
    }
    const candidate = localCandidate(identity, record, { ocrRequired, notes }, ctx);
    return succeeded(candidate, candidate.provenance, attempts);
  }

  async function resolveCustomSourceUrl(
    target: CustomProbeTarget,
    ctx: JobContext,
  ): Promise<{ url: string } | { error: ProviderError }> {
    if (!deps.http) {
      return {
        error: moduleProviderError(
          'unsupported',
          `未注入 HttpClient，无法调用自定义来源 ${target.providerId}`,
          target.providerId,
        ),
      };
    }
    let body: string;
    try {
      const response = await deps.http.request(target.url, {
        method: target.custom.method,
        timeoutMs: target.custom.timeoutMs || config.timeoutMs,
        headers: target.headers,
        signal: ctx.signal,
      });
      if (!isSuccessStatus(response.status)) {
        return {
          error: createProviderError({
            status: response.status,
            message: `自定义来源返回 HTTP ${response.status}`,
            provider: target.providerId,
          }),
        };
      }
      body = response.body;
    } catch (error) {
      return { error: errorFromUnknown(error, target.providerId, { cancelled: isAborted(ctx.signal) }) };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return {
        error: moduleProviderError('invalid_response', '自定义来源响应不是 JSON', target.providerId),
      };
    }
    const value = extractByPath(parsed, target.custom.responsePath);
    const candidateUrl =
      typeof value === 'string' ? value : isRecord(value) && typeof value.url === 'string' ? value.url : null;
    if (!candidateUrl) {
      return {
        error: moduleProviderError(
          'invalid_response',
          `自定义来源响应路径 ${target.custom.responsePath} 未取到全文地址`,
          target.providerId,
        ),
      };
    }
    const urlIssues = validateCustomSourceUrl(candidateUrl);
    if (urlIssues.length > 0) {
      return {
        error: moduleProviderError(
          'invalid_response',
          `自定义来源返回的全文地址无效（${urlIssues.join('；')}）`,
          target.providerId,
        ),
      };
    }
    return { url: candidateUrl };
  }

  async function fetchUrl(
    url: string,
    providerId: string,
    headers: Record<string, string>,
    accept: string | null,
    ctx: JobContext,
  ): Promise<{ response: FileFetchResponse } | { error: ProviderError }> {
    try {
      const response = await deps.fetcher.fetch({
        url,
        timeoutMs: config.timeoutMs,
        maxBytes: config.maxBytes,
        accept: accept ?? undefined,
        headers,
        signal: ctx.signal,
      });
      if (!isSuccessStatus(response.status)) {
        return {
          error: createProviderError({
            status: response.status,
            message: `HTTP ${response.status}`,
            provider: providerId,
          }),
        };
      }
      return { response };
    } catch (error) {
      return { error: errorFromUnknown(error, providerId, { cancelled: isAborted(ctx.signal) }) };
    }
  }

  function candidateFromResponse(
    identity: WorkIdentity,
    target: ProbeTarget,
    response: FileFetchResponse,
    validation: FileValidation,
    requestedUrl: string,
    ctx: JobContext,
  ): FulltextCandidate {
    const notes = [`内容校验：${validation.code}，${validation.byteSize} 字节`];
    if (validation.message) notes.push(validation.message);
    const provenance = provenanceAt(ctx, {
      provider: target.providerId,
      sourceUrl: response.url || requestedUrl,
      method: 'http-get',
      note: validation.message,
    });
    return {
      identity,
      attachment: null,
      file: createFulltextFileInfo({
        contentType: normalizeContentType(response.contentType),
        byteSize: validation.byteSize,
        // 不引入 PDF 解析依赖，页数一律未知。
        pageCount: null,
        checksum: null,
        isPdf: validation.isPdf,
      }),
      source: target.source,
      provenance,
      attachmentRecordOnly: false,
      ocrRequired: false,
      notes: uniqueNotes(notes),
    };
  }

  async function runProbe(target: ProbeTarget, identity: WorkIdentity, ctx: JobContext): Promise<ProbeOutcome> {
    const startedAt = Date.now();
    if (isAborted(ctx.signal)) {
      return {
        attempt: failedAttempt(target.providerId, moduleProviderError('cancelled', '任务已取消', target.providerId), 0),
        candidate: null,
      };
    }

    let url = target.url;
    let headers: Record<string, string> = {};
    let accept: string | null = null;
    if (target.kind === 'custom') {
      const resolved = await resolveCustomSourceUrl(target, ctx);
      if ('error' in resolved) {
        return {
          attempt: failedAttempt(target.providerId, resolved.error, Date.now() - startedAt),
          candidate: null,
        };
      }
      url = resolved.url;
      headers = target.headers;
    } else {
      accept = target.accept;
    }

    const fetched = await fetchUrl(url, target.providerId, headers, accept, ctx);
    if ('error' in fetched) {
      return { attempt: failedAttempt(target.providerId, fetched.error, Date.now() - startedAt), candidate: null };
    }

    const validation = validateFileResponse({
      bytes: fetched.response.bytes,
      contentType: fetched.response.contentType,
      declaredLength: fetched.response.declaredLength,
      maxBytes: config.maxBytes,
    });
    if (!validation.ok) {
      const error = moduleProviderError(
        'invalid_response',
        validation.message ?? '下载内容不满足全文要求',
        target.providerId,
        fetched.response.status,
      );
      return { attempt: failedAttempt(target.providerId, error, Date.now() - startedAt), candidate: null };
    }

    return {
      attempt: okAttempt(target.providerId, 'success', Date.now() - startedAt),
      candidate: candidateFromResponse(identity, target, fetched.response, validation, url, ctx),
    };
  }

  async function probeTarget(
    target: ProbeTarget,
    identity: WorkIdentity,
    ctx: JobContext,
  ): Promise<ProbeOutcome> {
    const key = `${identityKey(identity)}|${target.providerId}|${hashUrl(target.url)}`;
    const running = inflight.get(key);
    if (running) {
      const shared = await running;
      return {
        attempt: { ...shared.attempt },
        candidate: shared.candidate ? { ...shared.candidate, notes: [...shared.candidate.notes] } : null,
      };
    }
    const promise = runProbe(target, identity, ctx);
    inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      inflight.delete(key);
    }
  }

  async function resolveWithZotero(
    identity: WorkIdentity,
    ctx: JobContext,
  ): Promise<ProbeOutcome> {
    const startedAt = Date.now();
    const provider = 'zotero_resolver';
    const item = identity.item;
    if (!item) {
      return {
        attempt: okAttempt(provider, 'not_found', 0),
        candidate: null,
      };
    }
    try {
      const resolvers = await deps.gateway.getFileResolvers(item, config.resolverMethods, config.automaticResolvers);
      if (resolvers.length === 0) {
        return { attempt: okAttempt(provider, 'not_found', Date.now() - startedAt), candidate: null };
      }
      const created = await deps.gateway.addFileFromURLs(item, resolvers, {
        onBeforeRequest: () => {
          if (isAborted(ctx.signal)) throw new Error('任务已取消');
        },
        onAccessMethodStart: (method) => {
          ctx.logger.debug('Zotero 解析器开始尝试访问方式', { provider, method });
        },
      });
      const durationMs = Date.now() - startedAt;
      if (!created) {
        return { attempt: okAttempt(provider, 'not_found', durationMs), candidate: null };
      }
      const provenance = provenanceAt(ctx, {
        provider,
        sourceUrl: `zotero://select/library/items/${created.attachment.itemKey}`,
        method: 'resolver',
        note: null,
      });
      if (!created.fileExists) {
        // 原生下载留下记录但没有文件：如实标记，不当作可用全文。
        const recordOnly: FulltextCandidate = {
          identity,
          attachment: created.attachment,
          file: null,
          source: 'resolver',
          provenance,
          attachmentRecordOnly: true,
          ocrRequired: false,
          notes: ['Zotero 解析器创建了附件记录，但本地没有文件'],
        };
        return { attempt: okAttempt(provider, 'partial', durationMs), candidate: recordOnly };
      }
      const isPdf = isPdfContentType(created.contentType);
      const candidate: FulltextCandidate = {
        identity,
        attachment: created.attachment,
        file: createFulltextFileInfo({
          contentType: normalizeContentType(created.contentType),
          byteSize: null,
          pageCount: null,
          checksum: null,
          isPdf,
        }),
        source: 'resolver',
        provenance,
        attachmentRecordOnly: false,
        ocrRequired: false,
        notes: isPdf ? [] : [`非 PDF 全文（${created.contentType ?? '未声明类型'}）`],
      };
      return { attempt: okAttempt(provider, 'success', durationMs), candidate };
    } catch (error) {
      const providerError = errorFromUnknown(error, provider, { cancelled: isAborted(ctx.signal) });
      return { attempt: failedAttempt(provider, providerError, Date.now() - startedAt), candidate: null };
    }
  }

  async function findFulltext(identity: WorkIdentity, ctx: JobContext): Promise<FulltextResult> {
    const attempts: ProviderAttempt[] = [];
    if (isAborted(ctx.signal)) return cancelled<FulltextCandidate>(attempts);

    const notes: string[] = [];
    ctx.reportProgress({ currentLabel: identity.title ?? null });

    if (identity.item) {
      try {
        const inspection = inspectLocalAttachments(await deps.gateway.listLocalAttachments(identity.item));
        notes.push(...inspection.notes);
        if (inspection.state === 'readable_pdf' && inspection.readablePdf) {
          return findLocalPdf(identity, inspection.readablePdf, notes, ctx, attempts);
        }
      } catch (error) {
        const providerError = errorFromUnknown(error, 'local_attachment', { cancelled: isAborted(ctx.signal) });
        if (providerError.code === 'cancelled') return cancelled<FulltextCandidate>(attempts);
        notes.push('读取本地附件失败，继续查找外部来源');
        ctx.logger.warn('读取本地附件失败', { error: providerError.message });
      }
    }

    const settingsOrder = await resolveProviderOrder(ctx);
    notes.push(...settingsOrder.notes);
    if (settingsOrder.order === null) return notRequested<FulltextCandidate>(attempts);

    let fallback: FulltextCandidate | null = null;

    if (!config.allowNetwork) {
      notes.push('未启用网络探测，仅使用本地附件');
    } else {
      const plan = planProbeTargets({
        identity,
        customSources: config.customSources,
        order: settingsOrder.order,
        resolveHeaders: config.resolveCredentialHeaders,
      });
      notes.push(...plan.notes);

      for (const target of plan.targets) {
        if (isAborted(ctx.signal)) return cancelled<FulltextCandidate>(attempts);
        const outcome = await probeTarget(target, identity, ctx);
        attempts.push(outcome.attempt);
        if (outcome.attempt.status === 'cancelled' || outcome.attempt.error?.code === 'cancelled') {
          return cancelled<FulltextCandidate>(attempts);
        }
        if (outcome.candidate) {
          const candidate: FulltextCandidate = { ...outcome.candidate, notes: uniqueNotes([...notes, ...outcome.candidate.notes]) };
          if (candidate.file?.isPdf) return succeeded(candidate, candidate.provenance, attempts);
          fallback ??= candidate;
        }
      }

      if (config.allowZoteroAttachmentCreation && identity.item) {
        const outcome = await resolveWithZotero(identity, ctx);
        attempts.push(outcome.attempt);
        if (outcome.attempt.status === 'cancelled' || outcome.attempt.error?.code === 'cancelled') {
          return cancelled<FulltextCandidate>(attempts);
        }
        if (outcome.candidate) {
          const candidate: FulltextCandidate = { ...outcome.candidate, notes: uniqueNotes([...notes, ...outcome.candidate.notes]) };
          if (candidate.file?.isPdf) return succeeded(candidate, candidate.provenance, attempts);
          fallback ??= candidate;
        }
      }
    }

    if (isAborted(ctx.signal)) return cancelled<FulltextCandidate>(attempts);
    if (fallback) {
      const note = fallback.attachmentRecordOnly
        ? '只有附件记录、本地没有文件，需重新获取全文'
        : `只找到非 PDF 全文（${fallback.file?.contentType ?? '未声明类型'}），不能用于 PDF 文本抽取`;
      return partial(fallback, fallback.provenance, note, attempts);
    }

    const firstTransient = attempts.find(
      (attempt) => attempt.error?.code === 'network_timeout' || attempt.error?.code === 'server_error',
    );
    const allTransient =
      attempts.length > 0 &&
      attempts.every((attempt) => attempt.error?.code === 'network_timeout' || attempt.error?.code === 'server_error');
    if (allTransient && firstTransient?.error) {
      return failed<FulltextCandidate>(firstTransient.error, attempts);
    }

    if (attempts.some((attempt) => attempt.error?.code === 'access_denied')) {
      notes.push('来源返回 401/403：需要登录或机构访问权限，本模块不会尝试绕过');
    } else if (attempts.length > 0 && attempts.every((attempt) => attempt.error?.code === 'invalid_response')) {
      notes.push('返回内容都不是可用的 PDF（可能是登录页、订阅墙或错误页面）');
    }
    if (notes.length === 0) notes.push('未找到可访问全文');

    return notFound<FulltextCandidate>(attempts, uniqueNotes(notes).join('；'));
  }

  async function extractText(request: TextExtractionRequest, ctx: JobContext): Promise<LocatedTextResult> {
    const provider = 'local_attachment';
    const startedAt = Date.now();
    if (isAborted(ctx.signal)) {
      return cancelled<LocatedText>([failedAttempt(provider, moduleProviderError('cancelled', '任务已取消', provider), 0)]);
    }

    let layer: Awaited<ReturnType<FulltextGateway['extractPdfText']>>;
    try {
      layer = await deps.gateway.extractPdfText(request.attachment, request.maxPages);
    } catch (error) {
      const providerError = errorFromUnknown(error, provider, { cancelled: isAborted(ctx.signal) });
      return failed<LocatedText>(providerError, [failedAttempt(provider, providerError, Date.now() - startedAt)]);
    }
    const durationMs = Date.now() - startedAt;

    if (!layer) {
      return notFound<LocatedText>(
        [okAttempt(provider, 'not_found', durationMs)],
        '无法读取附件正文：文件缺失、受密码保护或没有文本层',
      );
    }

    const normalized = normalizeExtractedText(layer.text);
    if (!normalized) {
      return notFound<LocatedText>(
        [okAttempt(provider, 'not_found', durationMs)],
        '附件没有可抽取的文本层，可能是扫描件，需要 OCR；首版未提供 OCR',
      );
    }

    const fragmented = fragmentText(normalized, {
      maxFragments: config.maxFragments,
      fragmentSize: config.fragmentSize,
    });
    const provenance = provenanceAt(ctx, {
      provider,
      sourceUrl: `zotero://open-pdf/library/items/${request.attachment.itemKey}`,
      method: 'pdfworker',
      note: request.maxPages === null ? null : `只抽取前 ${request.maxPages} 页`,
    });
    const value: LocatedText = {
      fragments: fragmented.fragments,
      characterCount: fragmented.characterCount,
      pageCount: realPageCount(layer.totalPages),
      ocrRequired: false,
      provenance,
    };

    if (fragmented.truncated) {
      const note = `只返回前 ${fragmented.fragments.length} 个片段（全文 ${fragmented.characterCount} 字符）`;
      return partial(value, provenance, note, [okAttempt(provider, 'partial', durationMs)]);
    }
    return succeeded(value, provenance, [okAttempt(provider, 'success', durationMs)]);
  }

  return {
    findFulltext,
    extractText,
    inflightCount: () => inflight.size,
  };
}

/** 便于调用方判断结果是否可直接用于文本抽取。 */
export function isUsableFulltext(result: ProviderResult<FulltextCandidate>): boolean {
  return result.status === 'success' && result.value?.file?.isPdf === true;
}
