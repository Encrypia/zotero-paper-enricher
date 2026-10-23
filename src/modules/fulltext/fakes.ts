import { FulltextFetchError } from './errors.js';
import type { FetchFailureReason } from './errors.js';
import type { FileFetchRequest, FileFetchResponse, FileFetcher } from './fetcher.js';
import type { FulltextGateway, LocalAttachmentRecord, PdfTextLayer, ResolverMethod } from './gateway.js';
import type { HttpClient, HttpJsonResponse, HttpRequestOptions, HttpResponse } from '../../contracts/http.js';
import type { ItemRef, WorkIdentity } from '../../contracts/identity.js';

/**
 * 适配器 Fake：离线测试与集成前自检用。
 * 只实现接口，不访问 Zotero、不访问网络、不读写文件。
 */
export interface FakeGatewayCall {
  method: 'listLocalAttachments' | 'getFileResolvers' | 'addFileFromURLs' | 'extractPdfText';
  args: unknown[];
}

export interface FakeFulltextGatewayOptions {
  attachments?: LocalAttachmentRecord[];
  resolvers?: unknown[];
  createdAttachment?: LocalAttachmentRecord | null;
  /** 键为 `libraryId/itemKey` 或 itemKey。 */
  pdfText?: Record<string, PdfTextLayer | null>;
  pdfError?: Error | null;
  /** 模拟原生调用的耗时。 */
  delayMs?: number;
}

export interface FakeFulltextGateway extends FulltextGateway {
  readonly calls: FakeGatewayCall[];
  setAttachments(records: LocalAttachmentRecord[]): void;
  setPdfText(key: string, value: PdfTextLayer | null): void;
}

function attachmentKey(attachment: { libraryId: number; itemKey: string }): string {
  return `${attachment.libraryId}/${attachment.itemKey}`;
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createFakeFulltextGateway(options: FakeFulltextGatewayOptions = {}): FakeFulltextGateway {
  const calls: FakeGatewayCall[] = [];
  const state: Required<FakeFulltextGatewayOptions> = {
    attachments: options.attachments ?? [],
    resolvers: options.resolvers ?? [],
    createdAttachment: options.createdAttachment ?? null,
    pdfText: options.pdfText ?? {},
    pdfError: options.pdfError ?? null,
    delayMs: options.delayMs ?? 0,
  };

  return {
    calls,
    setAttachments(records) {
      state.attachments = records;
    },
    setPdfText(key, value) {
      state.pdfText[key] = value;
    },
    async listLocalAttachments(item: ItemRef) {
      calls.push({ method: 'listLocalAttachments', args: [item] });
      await delay(state.delayMs);
      return state.attachments.map((record) => ({ ...record }));
    },
    async getFileResolvers(item: ItemRef, methods: readonly ResolverMethod[], automatic: boolean) {
      calls.push({ method: 'getFileResolvers', args: [item, methods, automatic] });
      await delay(state.delayMs);
      return [...state.resolvers];
    },
    async addFileFromURLs(item, resolvers, hooks) {
      calls.push({ method: 'addFileFromURLs', args: [item, resolvers, hooks] });
      await delay(state.delayMs);
      await hooks.onBeforeRequest?.('https://example.invalid/fulltext.pdf');
      hooks.onAccessMethodStart?.('oa');
      return state.createdAttachment;
    },
    async extractPdfText(attachment, maxPages) {
      calls.push({ method: 'extractPdfText', args: [attachment, maxPages] });
      await delay(state.delayMs);
      if (state.pdfError) throw state.pdfError;
      if (maxPages === 0) return null;
      const key = attachmentKey(attachment);
      if (Object.prototype.hasOwnProperty.call(state.pdfText, key)) return state.pdfText[key] ?? null;
      if (Object.prototype.hasOwnProperty.call(state.pdfText, attachment.itemKey)) {
        return state.pdfText[attachment.itemKey] ?? null;
      }
      return null;
    },
  };
}

export interface FakeFileResponseSpec {
  status?: number;
  contentType?: string | null;
  bytes?: Uint8Array;
  declaredLength?: number | null;
  /** 跟随重定向后的最终地址；默认与请求地址相同。 */
  finalUrl?: string;
  delayMs?: number;
  /** 传输层失败：超时、网络错误或超大响应。 */
  failure?: { reason: FetchFailureReason; message?: string };
}

export interface FakeFileFetcher extends FileFetcher {
  readonly calls: FileFetchRequest[];
  route(url: string, spec: FakeFileResponseSpec): void;
}

function waitWithSignal(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new FulltextFetchError('aborted', '任务已取消'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new FulltextFetchError('aborted', '任务已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 未配置的地址一律返回 404，避免测试意外走真实逻辑。 */
export function createFakeFileFetcher(routes: Record<string, FakeFileResponseSpec> = {}): FakeFileFetcher {
  const calls: FileFetchRequest[] = [];
  const table = new Map<string, FakeFileResponseSpec>(Object.entries(routes));
  return {
    calls,
    route(url, spec) {
      table.set(url, spec);
    },
    async fetch(request: FileFetchRequest): Promise<FileFetchResponse> {
      calls.push(request);
      const spec = table.get(request.url);
      if (!spec) {
        return {
          status: 404,
          url: request.url,
          contentType: 'text/plain',
          declaredLength: null,
          bytes: new Uint8Array(0),
        };
      }
      await waitWithSignal(spec.delayMs ?? 0, request.signal);
      if (spec.failure) {
        throw new FulltextFetchError(spec.failure.reason, spec.failure.message ?? '模拟下载失败');
      }
      return {
        status: spec.status ?? 200,
        url: spec.finalUrl ?? request.url,
        contentType: spec.contentType ?? null,
        declaredLength: spec.declaredLength ?? null,
        bytes: spec.bytes ?? new Uint8Array(0),
      };
    },
  };
}

export interface FakeHttpRoute {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  url?: string;
}

export interface FakeHttpClient extends HttpClient {
  readonly calls: { url: string; options: HttpRequestOptions | undefined }[];
}

/** 自定义来源用的最小 HttpClient：只回放固定响应，不联网。 */
export function createFakeHttpClient(routes: Record<string, FakeHttpRoute> = {}): FakeHttpClient {
  const calls: { url: string; options: HttpRequestOptions | undefined }[] = [];
  const table = new Map<string, FakeHttpRoute>(Object.entries(routes));
  const send = async (url: string, options: HttpRequestOptions | undefined): Promise<HttpResponse> => {
    calls.push({ url, options });
    const route = table.get(url);
    return {
      status: route?.status ?? (route ? 200 : 404),
      url: route?.url ?? url,
      headers: route?.headers ?? {},
      body: route?.body ?? '',
    };
  };
  return {
    calls,
    request: send,
    async getJson<T>(url: string, options?: HttpRequestOptions): Promise<HttpJsonResponse<T>> {
      const response = await send(url, options);
      return { data: JSON.parse(response.body) as T, response };
    },
  };
}

export function bytesFromText(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** 构造带合法 %PDF- 文件头的字节；不解析内容，只用于校验逻辑。 */
export function pdfFixtureBytes(padding = 512): Uint8Array {
  const header = bytesFromText('%PDF-1.7\n');
  const bytes = new Uint8Array(header.length + Math.max(0, padding));
  bytes.set(header, 0);
  for (let index = header.length; index < bytes.length; index += 1) bytes[index] = 0x20;
  return bytes;
}

/** 构造登录页/订阅墙式 HTML 响应。 */
export function htmlFixtureBytes(title = 'Sign in'): Uint8Array {
  return bytesFromText(
    `<!DOCTYPE html>\n<html><head><title>${title}</title></head><body><form action="/login"></form></body></html>`,
  );
}

export function binaryFixtureBytes(content: string, padding = 32): Uint8Array {
  return bytesFromText(content.padEnd(content.length + Math.max(0, padding), ' '));
}

/** 便捷断言：附件记录。 */
export function attachmentRecord(
  libraryId: number,
  itemKey: string,
  contentType: string | null,
  fileExists: boolean,
): LocalAttachmentRecord {
  return { attachment: { libraryId, itemKey }, contentType, fileExists };
}

export interface FakeIdentityInput extends Partial<WorkIdentity> {
  libraryId?: number;
  itemKey?: string;
}

export const FAKE_PDF_TEXT: PdfTextLayer = {
  text: 'Abstract\nThis is a test paper.\n\n1. Introduction\nBody text.\n\nMethods\nWe did things.\n\nResults\nIt worked.\n',
  totalPages: 3,
  extractedPages: 1,
};
