import { TaskCancelledError } from '../../core/index.js';
import type { FileFetchRequest, FileFetchResponse, FileFetcher } from '../../modules/fulltext/index.js';
import type { RuntimeZotero } from '../runtime.js';

const ALL_STATUS_CODES = Array.from({ length: 500 }, (_unused, index) => index + 100);

function toBytes(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(0);
}

function contentLength(response: { getResponseHeader?: (name: string) => string | null }): number | null {
  try {
    const raw = response.getResponseHeader?.('content-length') ?? null;
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}

function contentType(response: { getResponseHeader?: (name: string) => string | null }): string | null {
  try {
    return response.getResponseHeader?.('content-type') ?? null;
  } catch {
    return null;
  }
}

/**
 * 字节级文件下载（供 04 校验 PDF）。
 *
 * 契约的 `HttpClient` 只返回字符串，无法可靠校验 PDF magic bytes 与真实字节数，
 * 因此这里直接用 `Zotero.HTTP.request` 且 `responseType: 'arraybuffer'`。
 * 若宿主不支持 arraybuffer，则退化为空字节，由 04 的校验判为不可用（不会误判成功）。
 */
export function createZoteroFileFetcher(zotero: RuntimeZotero): FileFetcher {
  return {
    async fetch(request: FileFetchRequest): Promise<FileFetchResponse> {
      const http = zotero.HTTP;
      if (!http) throw new Error('Zotero.HTTP 不可用');
      if (request.signal?.aborted) throw new TaskCancelledError();

      const pending = http.request('GET', request.url, {
        responseType: 'arraybuffer',
        timeout: request.timeoutMs,
        headers: {
          ...(request.headers ?? {}),
          ...(request.accept ? { Accept: request.accept } : {}),
        },
        successCodes: ALL_STATUS_CODES,
        followRedirects: true,
        errorDelayMax: 0,
        noRetryOnThrottle: true,
      });

      const response = request.signal
        ? await Promise.race([
            pending,
            new Promise<never>((_resolve, reject) => {
              request.signal?.addEventListener('abort', () => reject(new TaskCancelledError()), { once: true });
            }),
          ])
        : await pending;

      const declared = contentLength(response);
      if (declared !== null && declared > request.maxBytes) {
        // 超限不下载内容：交给 04 记为不可用，避免把大文件读进内存。
        return {
          status: response.status,
          url: response.responseURL ?? request.url,
          contentType: contentType(response),
          declaredLength: declared,
          bytes: new Uint8Array(0),
        };
      }

      return {
        status: response.status,
        url: response.responseURL ?? request.url,
        contentType: contentType(response),
        declaredLength: declared,
        bytes: toBytes(response.response),
      };
    },
  };
}
