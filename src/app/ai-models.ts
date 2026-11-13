import type { HttpClient } from '../contracts/http.js';
import { isSuccessStatus } from '../contracts/http.js';
import type { AiCredentialProvider } from '../modules/ai/index.js';
import { providerRoutingHeaders } from '../modules/ai/index.js';

/**
 * 列出 OpenAI 兼容服务的模型：`GET {baseUrl}/models`。
 *
 * 设置里的「模型」不再写默认值，改为连上服务商后按账号实际可用模型填充。
 * 与 AI 服务共用同一个凭据提供者，因此这里只传凭据引用，不接触密钥本体。
 */
export interface AiModelListerOptions {
  http: HttpClient;
  credentialProvider: AiCredentialProvider;
  /** 单次请求上限（毫秒）。 */
  timeoutMs?: number;
}

export interface AiModelListResult {
  ok: boolean;
  models: string[];
  /** 失败或不完整时的说明（已脱敏，不含密钥）。 */
  note: string | null;
}

/** 只保留可读的模型 id，并限制数量，避免把网关的完整列表塞进下拉。 */
const MAX_MODELS = 300;

function parseModelIds(payload: unknown, go = false): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  const ids: string[] = [];
  for (const entry of data) {
    if (go && !(entry && typeof entry === 'object' &&
      (entry as { api?: Record<string, unknown> }).api?.['chat-completions'])) continue;
    const id =
      entry && typeof entry === 'object'
        ? (entry as { id?: unknown; name?: unknown }).id ?? (entry as { name?: unknown }).name
        : null;
    if (typeof id === 'string' && id.trim()) ids.push(id.trim());
  }
  return [...new Set(ids)].sort((left, right) => left.localeCompare(right)).slice(0, MAX_MODELS);
}

export function createAiModelLister(options: AiModelListerOptions) {
  const sessionId = `pe-models-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const timeoutMs = options.timeoutMs ?? 20_000;

  return async function listAiModels(
    baseUrl: string,
    credentialRef: string | null,
  ): Promise<AiModelListResult> {
    const base = baseUrl.trim().replace(/\/+$/, '');
    if (!base) return { ok: false, models: [], note: '先填写接口地址' };
    if (!/^https:\/\//i.test(base)) return { ok: false, models: [], note: '接口地址必须使用 https' };
    if (!credentialRef) return { ok: false, models: [], note: '先保存凭据引用，再获取模型列表' };

    let apiKey: string | null = null;
    try {
      apiKey = await options.credentialProvider.resolve(credentialRef);
    } catch {
      return { ok: false, models: [], note: '读取凭据失败，请重新保存凭据引用' };
    }
    if (!apiKey) return { ok: false, models: [], note: '系统凭据库里找不到该凭据引用' };

    const go = /^https:\/\/opencode\.ai\/(?:zen\/go\/v1|inference\/go\/(?:openai\/)?v1)$/i.test(base);
    const url = go ? 'https://opencode.ai/inference/go/v1/models' : `${base}/models`;
    try {
      const response = await options.http.request(url, {
        method: 'GET',
        timeoutMs,
        headers: { ...providerRoutingHeaders(base, sessionId), authorization: `Bearer ${apiKey}`, accept: 'application/json' },
        maxBytes: 512 * 1024,
      });
      if (!isSuccessStatus(response.status)) {
        return { ok: false, models: [], note: `服务返回 HTTP ${response.status}` };
      }
      let payload: unknown = null;
      try {
        payload = JSON.parse(response.body);
      } catch {
        return { ok: false, models: [], note: '返回内容不是 JSON' };
      }
      const models = parseModelIds(payload, go);
      if (!models.length) return { ok: false, models: [], note: '该服务没有返回可用模型' };
      return { ok: true, models, note: null };
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).split(apiKey).join('[已隐藏]');
      return { ok: false, models: [], note: `获取模型列表失败：${message}` };
    }
  };
}
