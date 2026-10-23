import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../../src/contracts/http.js';
import type { RetryOptions } from '../../../src/modules/abstract/index.js';

export interface FakeRequest {
  url: string;
  options: HttpRequestOptions | undefined;
}

export interface FakeHttp {
  http: HttpClient;
  requests: FakeRequest[];
}

export type FakeHandler = (
  url: string,
  options: HttpRequestOptions | undefined,
  index: number,
) => HttpResponse | Promise<HttpResponse>;

export function jsonResponse(data: unknown, url: string, status = 200): HttpResponse {
  return {
    status,
    url,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  };
}

export function textResponse(body: string, url: string, status = 200): HttpResponse {
  return { status, url, headers: { 'content-type': 'text/html' }, body };
}

/** 内存 HttpClient：记录每次请求，按 handler 返回或抛错；不做真实网络访问。 */
export function createFakeHttp(handler: FakeHandler): FakeHttp {
  const requests: FakeRequest[] = [];
  const http: HttpClient = {
    async request(url, options) {
      requests.push({ url, options });
      return handler(url, options, requests.length);
    },
    async getJson<T>(url: string, options?: HttpRequestOptions) {
      const response = await http.request(url, options);
      return { data: JSON.parse(response.body) as T, response };
    },
  };
  return { http, requests };
}

/** 按顺序依次返回；最后一步会重复使用。 */
export function sequenceHandler(steps: Array<HttpResponse | Error>): FakeHandler {
  const last = steps[steps.length - 1];
  return (url, _options, index) => {
    const step = steps[Math.min(index - 1, steps.length - 1)] ?? last;
    if (!step) throw new Error('sequenceHandler 需要至少一步');
    if (step instanceof Error) throw step;
    return { ...step, url: step.url || url };
  };
}

/** 按 URL 片段路由：未命中的请求直接失败，避免测试悄悄打到别的来源。 */
export function urlRouter(routes: Array<{ match: string; response: HttpResponse | Error }>): FakeHandler {
  return (url) => {
    for (const route of routes) {
      if (url.includes(route.match)) {
        if (route.response instanceof Error) throw route.response;
        return { ...route.response, url: route.response.url || url };
      }
    }
    throw new Error(`未预期的请求：${url}`);
  };
}

export const noSleep = async (): Promise<void> => undefined;

export const FAST_RETRY: RetryOptions = { attempts: 2, delayMs: 0, sleep: noSleep };

export const LONG_ABSTRACT =
  'Rechargeable zinc-air batteries require bifunctional catalysts. Here we report a nitrogen-doped carbon framework ' +
  'that enables efficient oxygen reduction and evolution with a narrow voltage gap of 0.68 V and stable cycling ' +
  'over 500 hours, providing a practical route toward high-energy-density aqueous devices.';

export const SHORT_ABSTRACT = 'Too short to be used as an abstract.';

/** OpenAlex 的倒排索引按位置还原，测试用不重复的词保证位置连续。 */
export const OPENALEX_ABSTRACT =
  'Alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu.';

export function invertedIndex(text: string = OPENALEX_ABSTRACT): Record<string, number[]> {
  const index: Record<string, number[]> = {};
  text
    .trim()
    .split(/\s+/)
    .forEach((word, position) => {
      index[word] = [position];
    });
  return index;
}
