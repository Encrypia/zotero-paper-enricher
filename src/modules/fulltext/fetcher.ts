import type { HttpClient, HttpResponse } from '../../contracts/http.js';
import { FulltextFetchError } from './errors.js';

/**
 * 文件下载隔离层。
 *
 * 公共契约的 `HttpClient` 只返回字符串 body，无法可靠校验 PDF 字节（magic bytes、真实字节数），
 * 因此本模块另设字节级下载接口；真实绑定由集成任务用 Zotero.HTTP（responseType=arraybuffer）实现。
 */
export interface FileFetchRequest {
  url: string;
  timeoutMs: number;
  maxBytes: number;
  /** 期望的内容类型，用于 Accept 头。 */
  accept?: string;
  /** 附加请求头（自定义来源的凭据头由集成层解析后传入）。 */
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface FileFetchResponse {
  status: number;
  /** 跟随重定向后的最终地址。 */
  url: string;
  contentType: string | null;
  /** Content-Length 声明值；缺失为 null。 */
  declaredLength: number | null;
  bytes: Uint8Array;
}

export interface FileFetcher {
  fetch(request: FileFetchRequest): Promise<FileFetchResponse>;
}

/** 从响应头里取第一个命中的名字，大小写不敏感。 */
export function headerValue(headers: Record<string, string>, name: string): string | null {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return null;
}

function parseContentLength(headers: Record<string, string>): number | null {
  const raw = headerValue(headers, 'content-length');
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** 把字符串 body 还原成字节：按 latin1 逐字符映射，保证 0-255 的二进制内容不丢失。 */
function binaryStringToBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) bytes[index] = value.charCodeAt(index) & 0xff;
  return bytes;
}

export interface HttpClientFileFetcherOptions {
  /** 注入的 HttpClient 是否把二进制以 latin1 原始字节返回；默认 true。 */
  binaryAsLatin1?: boolean;
  /** 契约响应体若被包装成 base64（例如 { base64, encoding: 'base64' }），在此解码。 */
  decodeBase64Json?: boolean;
}

function decodeBody(body: string, options: HttpClientFileFetcherOptions): Uint8Array {
  if (options.decodeBase64Json) {
    try {
      const parsed = JSON.parse(body) as { base64?: unknown; encoding?: unknown };
      if (parsed.encoding === 'base64' && typeof parsed.base64 === 'string') {
        return base64ToBytes(parsed.base64);
      }
    } catch {
      // 不是 JSON 包装，按原始 body 处理。
    }
  }
  if (options.binaryAsLatin1 === false) return new TextEncoder().encode(body);
  return binaryStringToBytes(body);
}

/**
 * 用契约 `HttpClient` 实现字节下载。
 *
 * 局限：`HttpResponse.body` 是字符串，真实字节数取决于注入实现的解码方式；
 * 生产环境应直接提供 arraybuffer 版 FileFetcher（见 HANDOFF 的接口变更请求）。
 */
export function createHttpClientFileFetcher(
  client: HttpClient,
  options: HttpClientFileFetcherOptions = {},
): FileFetcher {
  const settings: HttpClientFileFetcherOptions = { binaryAsLatin1: true, decodeBase64Json: false, ...options };
  return {
    async fetch(request: FileFetchRequest): Promise<FileFetchResponse> {
      const headers: Record<string, string> = { ...(request.headers ?? {}) };
      if (request.accept) headers.Accept = request.accept;
      const response: HttpResponse = await client.request(request.url, {
        method: 'GET',
        timeoutMs: request.timeoutMs,
        signal: request.signal,
        maxBytes: request.maxBytes,
        headers,
      });
      const bytes = decodeBody(response.body, settings);
      if (bytes.length > request.maxBytes) {
        throw new FulltextFetchError('too_large', `响应超过 ${request.maxBytes} 字节上限`, response.status);
      }
      return {
        status: response.status,
        url: response.url,
        contentType: headerValue(response.headers, 'content-type'),
        declaredLength: parseContentLength(response.headers),
        bytes,
      };
    },
  };
}
