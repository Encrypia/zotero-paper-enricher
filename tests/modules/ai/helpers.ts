import type { AiProviderConfig, AiStructuredRequest } from '../../../src/contracts/ai.js';
import type { HttpClient, HttpJsonResponse, HttpRequestOptions, HttpResponse } from '../../../src/contracts/http.js';
import type { JobContext } from '../../../src/contracts/jobs.js';
import type { JobLogger, LogEntry } from '../../../src/contracts/logging.js';
import { createMockJobContext, type MockJobContext } from '../../../src/contracts/mocks/index.js';
import { createLogger, createMemorySink } from '../../../src/core/logger.js';
import type { AiCredentialProvider } from '../../../src/modules/ai/types.js';

/** 假密钥：只用来说明脱敏，任何真实密钥都不得进入测试。 */
export const TEST_SECRET = 'sk-test-not-real-0000000000';
export const TEST_CREDENTIAL_ID = 'cred-test';
export const FAKE_ENDPOINT = 'https://api.example.invalid/v1/chat/completions';

export interface RecordedCall {
  url: string;
  options: HttpRequestOptions | undefined;
  body: unknown;
}

type ReplyHandler = () => Promise<HttpResponse>;

export type FakeReply = HttpResponse | ReplyHandler;

export interface FakeHttpStats {
  current: number;
  max: number;
}

export interface FakeHttp extends HttpClient {
  readonly calls: RecordedCall[];
  readonly stats: FakeHttpStats;
  enqueue(reply: FakeReply): void;
  enqueueJson(body: unknown, status?: number, headers?: Record<string, string>): void;
  enqueueText(body: string, status?: number, headers?: Record<string, string>): void;
  enqueueReject(error: unknown): void;
  setDefault(reply: FakeReply): void;
}

export function createAbortError(): Error {
  const error = new Error('已取消');
  error.name = 'AbortError';
  return error;
}

function parseBody(body: string | undefined): unknown {
  if (typeof body !== 'string') return undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

/** 注入式 HttpClient 假实现：不发真实网络请求，按队列返回预置响应。 */
export function createFakeHttp(): FakeHttp {
  const queue: FakeReply[] = [];
  const calls: RecordedCall[] = [];
  const stats: FakeHttpStats = { current: 0, max: 0 };
  let fallback: FakeReply | null = null;

  const respond = async (reply: FakeReply): Promise<HttpResponse> =>
    typeof reply === 'function' ? reply() : reply;

  const http: FakeHttp = {
    calls,
    stats,
    enqueue(reply: FakeReply): void {
      queue.push(reply);
    },
    enqueueJson(body: unknown, status = 200, headers: Record<string, string> = {}): void {
      queue.push({ status, url: FAKE_ENDPOINT, headers, body: JSON.stringify(body) });
    },
    enqueueText(body: string, status = 200, headers: Record<string, string> = {}): void {
      queue.push({ status, url: FAKE_ENDPOINT, headers, body });
    },
    enqueueReject(error: unknown): void {
      queue.push(async () => {
        throw error;
      });
    },
    setDefault(reply: FakeReply): void {
      fallback = reply;
    },
    async request(url: string, options?: HttpRequestOptions): Promise<HttpResponse> {
      calls.push({ url, options, body: parseBody(options?.body) });
      stats.current += 1;
      stats.max = Math.max(stats.max, stats.current);
      try {
        if (options?.signal?.aborted) throw createAbortError();
        const reply = queue.shift() ?? fallback;
        if (!reply) throw new Error(`没有预置的响应：${url}`);
        return await respond(reply);
      } finally {
        stats.current -= 1;
      }
    },
    async getJson<T>(url: string, options?: HttpRequestOptions): Promise<HttpJsonResponse<T>> {
      const response = await http.request(url, options);
      return { data: JSON.parse(response.body) as T, response };
    },
  };
  return http;
}

export interface ChatRequestBody {
  model?: string;
  messages?: { role: string; content: string }[];
  temperature?: number;
  max_tokens?: number;
  response_format?: {
    type?: string;
    json_schema?: { name?: string; strict?: boolean; schema?: unknown };
  };
}

export function readChatBody(call: RecordedCall): ChatRequestBody {
  return (call.body ?? {}) as ChatRequestBody;
}

export interface ChatPayloadPatch {
  model?: string;
  usage?: unknown;
  finishReason?: string | null;
}

/** OpenAI 兼容的成功响应体。 */
export function chatCompletion(content: string, patch: ChatPayloadPatch = {}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: 'chatcmpl-test',
    model: patch.model ?? 'test-model',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: patch.finishReason ?? 'stop',
      },
    ],
  };
  if (patch.usage !== undefined) payload.usage = patch.usage;
  return payload;
}

export function testConfig(patch: Partial<AiProviderConfig> = {}): AiProviderConfig {
  return {
    providerId: 'test-provider',
    baseUrl: 'https://api.example.invalid/v1',
    model: 'test-model',
    timeoutMs: 60_000,
    maxConcurrency: 1,
    contextLimitTokens: null,
    credential: { credentialId: TEST_CREDENTIAL_ID },
    ...patch,
  };
}

/** 延迟响应，用来观察是否串行。 */
export function delayedReply(payload: unknown, delayMs = 5): FakeReply {
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return {
      status: 200,
      url: FAKE_ENDPOINT,
      headers: {},
      body: JSON.stringify(payload),
    };
  };
}

export function testCredentials(secret: string = TEST_SECRET): AiCredentialProvider {
  return {
    resolve: (credentialId: string) => (credentialId === TEST_CREDENTIAL_ID ? secret : null),
  };
}

export interface CapturedLogs {
  logger: JobLogger;
  entries: LogEntry[];
}

export function createCapturedLogger(): CapturedLogs {
  const sink = createMemorySink();
  const logger = createLogger({ sink, scope: 'ai-test', level: 'debug' });
  return { logger, entries: sink.entries };
}

export function createTestContext(logger?: JobLogger): MockJobContext {
  return createMockJobContext({ logger: logger ?? createCapturedLogger().logger });
}

export const NOTE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['oneLine'],
  properties: {
    oneLine: { type: 'string' },
    findings: { type: 'array', items: { type: 'string' } },
  },
};

export function structuredRequest(patch: Partial<AiStructuredRequest> = {}): AiStructuredRequest {
  return {
    task: 'notes',
    systemPrompt: '你是论文分析助手，按给定结构输出。',
    materials: [{ materialId: 'm1', kind: 'abstract', text: '示例摘要正文，只用于离线测试。' }],
    schemaName: 'note_output',
    schema: NOTE_SCHEMA,
    maxOutputTokens: 256,
    cacheKey: null,
    maxInputCharacters: null,
    confirmation: null,
    ...patch,
  };
}

export interface PreviewCapable {
  previewMaterials(request: AiStructuredRequest, ctx: JobContext): Promise<{ previewId: string }>;
}

/** 走一遍预览，拿到 previewId 后构造带确认的请求。 */
export async function confirmRequest(
  service: PreviewCapable,
  request: AiStructuredRequest,
  ctx: JobContext,
): Promise<AiStructuredRequest> {
  const preview = await service.previewMaterials(request, ctx);
  return { ...request, confirmation: { previewId: preview.previewId, confirmedAt: ctx.now() } };
}
