import type { ProviderError } from './errors.js';

/**
 * 外部 HTTP 访问契约。
 *
 * 各模块不得直接依赖 Zotero.HTTP 或 fetch：真实实现由 12 注入（Zotero.HTTP），
 * 测试用内存实现。这样 03/04/05/06/07 共用同一套超时、取消与错误分类。
 */
export interface HttpRequestOptions {
  method?: 'GET' | 'POST';
  /** 毫秒；未指定时使用客户端默认值。 */
  timeoutMs?: number;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  /** 允许的响应体上限（字节）。超限视为 invalid_response，避免把大文件读进内存。 */
  maxBytes?: number;
}

export interface HttpResponse {
  status: number;
  /** 跟随重定向后的最终地址。 */
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface HttpJsonResponse<T> {
  data: T;
  response: HttpResponse;
}

export interface HttpClient {
  /** 以文本返回响应；非 2xx 不抛错，由调用方按 status 判断。 */
  request(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
  getJson<T>(url: string, options?: HttpRequestOptions): Promise<HttpJsonResponse<T>>;
}

export class HttpError extends Error {
  readonly providerError: ProviderError;

  constructor(providerError: ProviderError) {
    super(providerError.message);
    this.name = 'HttpError';
    this.providerError = providerError;
  }
}

/** 请求地址校验：只允许 http/https，禁止内嵌凭据。 */
export function validateHttpUrl(url: string): string[] {
  const issues: string[] = [];
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return ['地址格式无效'];
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') issues.push('只支持 http/https 地址');
  if (parsed.username || parsed.password) issues.push('地址不得内嵌用户名或密码');
  return issues;
}

/** 自定义来源必须使用 https；内置来源允许 http（本机服务）。 */
export function validateCustomSourceUrl(url: string): string[] {
  const issues = validateHttpUrl(url);
  if (!issues.length && !url.startsWith('https://')) issues.push('自定义来源必须使用 https');
  return issues;
}

/** 重定向与临时错误之外的 2xx 视为成功。 */
export function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}
