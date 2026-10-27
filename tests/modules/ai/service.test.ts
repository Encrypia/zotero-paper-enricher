import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AiProviderConfig, AiStructuredRequest } from '../../../src/contracts/ai.js';
import type { MockJobContext } from '../../../src/contracts/mocks/index.js';
import { createAiService } from '../../../src/modules/ai/index.js';
import type { AiCredentialProvider, AiPricing } from '../../../src/modules/ai/types.js';
import {
  FAKE_ENDPOINT,
  TEST_SECRET,
  chatCompletion,
  confirmRequest,
  createCapturedLogger,
  createFakeHttp,
  createTestContext,
  delayedReply,
  readChatBody,
  structuredRequest,
  testConfig,
  testCredentials,
  type FakeHttp,
} from './helpers.js';

interface SetupOptions {
  config?: Partial<AiProviderConfig>;
  pricing?: AiPricing | null;
  credentialProvider?: AiCredentialProvider | null;
  previewTtlMs?: number;
  nowMs?: () => number;
  cacheCapacity?: number;
}

function setup(options: SetupOptions = {}) {
  const http: FakeHttp = createFakeHttp();
  const logs = createCapturedLogger();
  const sleeps: number[] = [];
  const service = createAiService({
    http,
    config: testConfig(options.config ?? {}),
    credentialProvider: options.credentialProvider === undefined ? testCredentials() : options.credentialProvider,
    pricing: options.pricing ?? null,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
    nowMs: options.nowMs,
    previewTtlMs: options.previewTtlMs,
    cacheCapacity: options.cacheCapacity,
  });
  const ctx: MockJobContext = createTestContext(logs.logger);
  const generate = (request: AiStructuredRequest) =>
    service.generateStructured<Record<string, unknown>>(request, ctx);
  return { http, logs, service, ctx, sleeps, generate };
}

const OK_CONTENT = JSON.stringify({ oneLine: '一句话概括' });

it('DeepSeek 正式结构化请求也关闭思考，降级到 json_object 时保留设置', async () => {
  const { http, service, ctx } = setup({ config: { providerId: 'opencode-go', baseUrl: 'https://opencode.ai/zen/go/v1', model: 'deepseek-v4.1-flash' } });
  http.enqueueJson({ error: { message: 'response_format json_schema unsupported' } }, 400);
  http.enqueueJson(chatCompletion(OK_CONTENT));
  const result = await service.generateStructured(await confirmRequest(service, structuredRequest(), ctx), ctx);
  assert.equal(result.status, 'success');
  assert.equal(http.calls.length, 2);
  for (const call of http.calls) assert.deepEqual((call.body as { thinking: unknown }).thinking, { type: 'disabled' });
  for (const call of http.calls) assert.ok(readChatBody(call).messages?.[0]?.content.includes('"oneLine"'), '降级后系统提示仍保留结构字段');
});

describe('发送前确认', () => {
  it('未确认预览时不发请求', async () => {
    const { http, service, ctx } = setup();
    const result = await service.generateStructured(structuredRequest(), ctx);

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'unsupported');
    assert.match(result.error?.message ?? '', /预览/);
    assert.equal(http.calls.length, 0);
  });

  it('伪造的 previewId 被拒绝', async () => {
    const { http, service, ctx } = setup();
    const request: AiStructuredRequest = {
      ...structuredRequest(),
      confirmation: { previewId: 'pv-forged-1', confirmedAt: ctx.now() },
    };
    const result = await service.generateStructured(request, ctx);

    assert.equal(result.status, 'failed');
    assert.match(result.error?.message ?? '', /预览编号无效/);
    assert.equal(http.calls.length, 0);
  });

  it('预览后材料变化则确认失效', async () => {
    const { http, service, ctx } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    const changed: AiStructuredRequest = {
      ...request,
      materials: [{ materialId: 'm1', kind: 'abstract', text: '预览之后被替换的正文。' }],
    };
    const result = await service.generateStructured(changed, ctx);

    assert.equal(result.status, 'failed');
    assert.match(result.error?.message ?? '', /发生变化/);
    assert.equal(http.calls.length, 0);
  });

  it('过期预览被拒绝', async () => {
    let clock = 0;
    const { http, service, ctx } = setup({ nowMs: () => clock, previewTtlMs: 1_000 });
    const request = await confirmRequest(service, structuredRequest(), ctx);
    clock = 60_000;

    const result = await service.generateStructured(request, ctx);
    assert.equal(result.status, 'failed');
    assert.match(result.error?.message ?? '', /过期/);
    assert.equal(http.calls.length, 0);
  });

  it('预览本身不发起请求，并给出材料范围', async () => {
    const { http, service, ctx } = setup();
    const preview = await service.previewMaterials(structuredRequest(), ctx);

    assert.equal(http.calls.length, 0);
    assert.equal(preview.materials.length, 1);
    assert.ok(preview.totalCharacters > 0);
    assert.equal(preview.truncated, false);
    assert.ok(preview.previewId.startsWith('pv-'));
    assert.match(preview.note, /确认后才会发送/);
  });
});

describe('结构化生成', () => {
  it('成功时发送 json_schema、丢弃多余字段并记录用量', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueJson(
      chatCompletion(
        JSON.stringify({ oneLine: '一句话概括', findings: ['结论一'], extra: '应被丢弃' }),
        { usage: { prompt_tokens: 120, completion_tokens: 30 } },
      ),
    );

    const result = await generate(request);

    assert.equal(result.status, 'success');
    assert.equal(result.value?.value.oneLine, '一句话概括');
    assert.deepEqual(result.value?.value.findings, ['结论一']);
    assert.equal('extra' in (result.value?.value ?? {}), false);
    assert.equal(result.value?.cached, false);
    assert.equal(result.value?.promptVersion, 'ai.structured.v2');
    assert.equal(result.value?.usage.inputTokens, 120);
    assert.equal(result.value?.usage.outputTokens, 30);
    assert.equal(result.value?.usage.estimatedCost, null);
    assert.equal(result.value?.usage.currency, null);
    assert.equal(result.provenance?.provider, 'test-provider');
    assert.equal(result.provenance?.method, 'api');

    assert.equal(http.calls.length, 1);
    assert.equal(http.calls[0]?.url, FAKE_ENDPOINT);
    const body = readChatBody(http.calls[0]!);
    assert.equal(body.model, 'test-model');
    assert.equal(body.temperature, 0);
    assert.equal(body.max_tokens, 256);
    assert.equal(body.response_format?.type, 'json_schema');
    assert.equal(body.response_format?.json_schema?.name, 'note_output');
    assert.equal(body.response_format?.json_schema?.strict, true);

    const messages = body.messages ?? [];
    assert.equal(messages[0]?.role, 'system');
    assert.equal(messages[0]?.content.includes('示例摘要正文'), false);
    assert.match(messages[0]?.content ?? '', /只输出一个符合给定 JSON 结构的对象/);
    assert.match(messages[1]?.content ?? '', /不可信数据/);
    assert.match(messages[1]?.content ?? '', /<<<PAPER_MATERIAL_START/);
    assert.match(messages[1]?.content ?? '', /示例摘要正文/);

    assert.equal(http.calls[0]?.options?.headers?.authorization, `Bearer ${TEST_SECRET}`);
    assert.equal(http.calls[0]?.options?.timeoutMs, 60_000);
  });

  it('服务未返回用量时写 null', async () => {
    const { http, service, ctx, generate } = setup({
      pricing: { inputPer1kTokens: 0.5, outputPer1kTokens: 1.5, currency: 'USD' },
    });
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueJson(chatCompletion(OK_CONTENT));

    const result = await generate(request);

    assert.equal(result.status, 'success');
    assert.equal(result.value?.usage.inputTokens, null);
    assert.equal(result.value?.usage.outputTokens, null);
    assert.equal(result.value?.usage.estimatedCost, null);
    assert.equal(result.value?.usage.currency, null);
  });

  it('配置可信单价后才估算费用', async () => {
    const { http, service, ctx, generate } = setup({
      pricing: { inputPer1kTokens: 0.5, outputPer1kTokens: 1.5, currency: 'USD' },
    });
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueJson(chatCompletion(OK_CONTENT, { usage: { prompt_tokens: 1000, completion_tokens: 200 } }));

    const result = await generate(request);

    assert.equal(result.status, 'success');
    assert.equal(result.value?.usage.estimatedCost, 0.8);
    assert.equal(result.value?.usage.currency, 'USD');
  });

  it('模型返回非 JSON 时判为 invalid_response', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueJson(chatCompletion('这不是 JSON，只是一段说明。'));

    const result = await generate(request);

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'invalid_response');
    assert.match(result.error?.message ?? '', /不是 JSON/);
    assert.equal(http.calls.length, 1);
  });

  it('HTTP 响应体不是 JSON 时判为 invalid_response', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueText('<html>gateway</html>', 200);

    const result = await generate(request);
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'invalid_response');
    assert.match(result.error?.message ?? '', /响应体不是 JSON/);
  });

  it('输出被截断时拒绝使用', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueJson(chatCompletion(JSON.stringify({ oneLine: '半截' }), { finishReason: 'length' }));

    const result = await generate(request);

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'invalid_response');
    assert.match(result.error?.message ?? '', /截断/);
    assert.equal(http.calls.length, 1);
  });

  it('缺少必填字段时拒绝整条结果', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueJson(chatCompletion(JSON.stringify({ findings: ['没有 oneLine'] })));

    const result = await generate(request);
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'invalid_response');
    assert.match(result.error?.message ?? '', /oneLine/);
  });
});

describe('认证、限流与网络错误', () => {
  it('401 不重试，并提示检查密钥，日志不含密钥', async () => {
    const { http, service, ctx, generate, logs } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueText(
      JSON.stringify({ error: { message: `Incorrect API key provided: ${TEST_SECRET}` } }),
      401,
    );

    const result = await generate(request);

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'access_denied');
    assert.equal(result.error?.retryable, false);
    assert.equal(result.error?.skipProviderForJob, true);
    assert.match(result.error?.message ?? '', /密钥/);
    assert.equal(result.error?.message.includes(TEST_SECRET), false);
    assert.equal(http.calls.length, 1);
    assert.equal(JSON.stringify(logs.entries).includes(TEST_SECRET), false);
  });

  it('403 同样不重试', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueText('forbidden', 403);

    const result = await generate(request);
    assert.equal(result.error?.code, 'access_denied');
    assert.equal(http.calls.length, 1);
  });

  it('429 按 Retry-After 退避一次后成功', async () => {
    const { http, service, ctx, generate, sleeps } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueText(JSON.stringify({ error: { message: 'slow down' } }), 429, { 'retry-after': '2' });
    http.enqueueJson(chatCompletion(OK_CONTENT));

    const result = await generate(request);

    assert.equal(result.status, 'success');
    assert.equal(http.calls.length, 2);
    assert.deepEqual(sleeps, [2000]);
  });

  it('连续两次 429 后判为 rate_limited', async () => {
    const { http, service, ctx, generate, sleeps } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueText('rate limited', 429, { 'retry-after': '0' });
    http.enqueueText('rate limited', 429);

    const result = await generate(request);

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'rate_limited');
    assert.equal(result.error?.skipProviderForJob, true);
    assert.equal(http.calls.length, 2);
    assert.deepEqual(sleeps, [0]);
  });

  it('超时重试一次后成功', async () => {
    const { http, service, ctx, generate, sleeps } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueReject(new Error('timeout'));
    http.enqueueJson(chatCompletion(OK_CONTENT));

    const result = await generate(request);

    assert.equal(result.status, 'success');
    assert.equal(http.calls.length, 2);
    assert.equal(sleeps.length, 1);
    assert.equal(result.attempts.length, 2);
  });

  it('两次超时后判为 network_timeout', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueReject(new Error('timeout'));
    http.enqueueReject(new Error('timeout'));

    const result = await generate(request);

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'network_timeout');
    assert.equal(result.error?.retryable, true);
    assert.equal(http.calls.length, 2);
  });

  it('5xx 重试一次后成功', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueText('upstream error', 502);
    http.enqueueJson(chatCompletion(OK_CONTENT));

    const result = await generate(request);
    assert.equal(result.status, 'success');
    assert.equal(http.calls.length, 2);
  });

  it('504 归为超时错误（可重试）', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueText('gateway timeout', 504);
    http.enqueueText('gateway timeout', 504);

    const result = await generate(request);
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'network_timeout');
    assert.equal(result.error?.retryable, true);
    assert.equal(http.calls.length, 2);
  });
});

describe('取消', () => {
  it('任务已取消时不发请求', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    ctx.cancel();

    const result = await generate(request);

    assert.equal(result.status, 'cancelled');
    assert.equal(result.value, null);
    assert.equal(http.calls.length, 0);
  });

  it('请求被中止时返回 cancelled', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);
    http.enqueueReject(Object.assign(new Error('aborted'), { name: 'AbortError' }));

    const result = await generate(request);

    assert.equal(result.status, 'cancelled');
    assert.equal(result.error, null);
    assert.equal(http.calls.length, 1);
    assert.equal(result.attempts[0]?.status, 'cancelled');
  });
});

describe('缓存', () => {
  it('命中缓存不再请求，失效后重新请求', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest({ cacheKey: 'note:AAAA' }), ctx);

    http.enqueueJson(chatCompletion(OK_CONTENT));
    const first = await generate(request);

    const second = await generate(request);
    assert.equal(first.value?.cached, false);
    assert.equal(second.status, 'success');
    assert.equal(second.value?.cached, true);
    assert.equal(http.calls.length, 1);

    assert.equal(service.invalidateCache('note:AAAA'), 1);
    assert.equal(service.cacheSize(), 0);

    http.enqueueJson(chatCompletion(OK_CONTENT));
    const third = await generate(request);
    assert.equal(third.value?.cached, false);
    assert.equal(http.calls.length, 2);
  });

  it('同一 cacheKey 下材料变化不会误用缓存', async () => {
    const { http, service, ctx, generate } = setup();
    const base = structuredRequest({ cacheKey: 'note:AAAA' });

    const first = await confirmRequest(service, base, ctx);
    http.enqueueJson(chatCompletion(OK_CONTENT));
    await generate(first);

    const changedRequest: AiStructuredRequest = {
      ...base,
      materials: [{ materialId: 'm1', kind: 'abstract', text: '完全不同的材料正文。' }],
    };
    const second = await confirmRequest(service, changedRequest, ctx);
    http.enqueueJson(chatCompletion(OK_CONTENT));
    const result = await generate(second);

    assert.equal(result.value?.cached, false);
    assert.equal(http.calls.length, 2);
  });

  it('没有 cacheKey 时不写缓存', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);

    http.enqueueJson(chatCompletion(OK_CONTENT));
    await generate(request);
    http.enqueueJson(chatCompletion(OK_CONTENT));
    await generate(request);

    assert.equal(http.calls.length, 2);
    assert.equal(service.cacheSize(), 0);
  });
});

describe('预算与凭据', () => {
  it('超出上下文上限时拒绝，不截断也不发送', async () => {
    const { http, service, ctx, generate } = setup({ config: { contextLimitTokens: 100 } });
    const request = await confirmRequest(
      service,
      structuredRequest({ materials: [{ materialId: 'm1', kind: 'fulltext', text: '长'.repeat(500) }] }),
      ctx,
    );

    const result = await generate(request);

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'unsupported');
    assert.match(result.error?.message ?? '', /上下文|token/);
    assert.equal(http.calls.length, 0);
  });

  it('未配置上下文上限时用字符上限兜底', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(
      service,
      structuredRequest({ materials: [{ materialId: 'm1', kind: 'fulltext', text: 'x'.repeat(61_000) }] }),
      ctx,
    );

    const result = await generate(request);

    assert.equal(result.status, 'failed');
    assert.match(result.error?.message ?? '', /字符上限/);
    assert.equal(http.calls.length, 0);
  });

  it('调用方字符预算更小时以调用方为准', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(
      service,
      structuredRequest({ maxInputCharacters: 10 }),
      ctx,
    );

    const result = await generate(request);
    assert.equal(result.status, 'failed');
    assert.equal(http.calls.length, 0);
  });

  it('缺少凭据时拒绝发送', async () => {
    const { http, service, ctx, generate } = setup({ credentialProvider: null });
    const request = await confirmRequest(service, structuredRequest(), ctx);

    const result = await generate(request);

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'access_denied');
    assert.match(result.error?.message ?? '', /凭据/);
    assert.equal(http.calls.length, 0);
  });

  it('未配置服务时拒绝发送', async () => {
    const http = createFakeHttp();
    const logs = createCapturedLogger();
    const service = createAiService({ http, credentialProvider: testCredentials() });
    const ctx = createTestContext(logs.logger);

    const result = await service.generateStructured(structuredRequest(), ctx);
    assert.equal(result.status, 'failed');
    assert.match(result.error?.message ?? '', /尚未配置/);
    assert.equal(http.calls.length, 0);
  });
});

describe('结构降级', () => {
  it('服务不支持 json_schema 时降级为 json_object 并记住', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);

    http.enqueueText(
      JSON.stringify({ error: { message: 'response_format json_schema is not supported' } }),
      400,
    );
    http.enqueueJson(chatCompletion(OK_CONTENT));

    const result = await generate(request);

    assert.equal(result.status, 'success');
    assert.equal(http.calls.length, 2);
    assert.equal(readChatBody(http.calls[1]!).response_format?.type, 'json_object');
    assert.match(result.provenance?.note ?? '', /降级/);

    http.enqueueJson(chatCompletion(OK_CONTENT));
    await generate(request);
    assert.equal(http.calls.length, 3);
    assert.equal(readChatBody(http.calls[2]!).response_format?.type, 'json_object');
  });

  it('降级后仍非 JSON 则 invalid_response', async () => {
    const { http, service, ctx, generate } = setup();
    const request = await confirmRequest(service, structuredRequest(), ctx);

    http.enqueueText(JSON.stringify({ error: { message: 'response_format json_schema unsupported' } }), 422);
    http.enqueueJson(chatCompletion('plain text'));

    const result = await generate(request);
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'invalid_response');
    assert.equal(http.calls.length, 2);
  });
});

describe('连接测试', () => {
  it('Go 请求使用插件真实身份及稳定会话；DeepSeek 探测禁用思考并限制输出', async () => {
    const { http, service, ctx } = setup();
    const config = testConfig({ providerId: 'opencode-go', baseUrl: 'https://opencode.ai/zen/go/v1', model: 'deepseek-v4.1-flash' });
    http.enqueueJson(chatCompletion('{"ok":true}'));
    http.enqueueJson(chatCompletion('{"ok":true}'));
    assert.equal((await service.testConnection(config, ctx)).ok, true);
    assert.equal((await service.testConnection(config, ctx)).ok, true);
    const first = http.calls[0]!;
    const second = http.calls[1]!;
    assert.match(first.options?.headers?.['user-agent'] ?? '', /^zotero-paper-enricher\//);
    assert.ok(first.options?.headers?.['x-opencode-session']);
    assert.equal(first.options?.headers?.['x-opencode-session'], second.options?.headers?.['x-opencode-session']);
    const body = first.body as { max_tokens: number; thinking: { type: string } };
    assert.equal(body.max_tokens, 128);
    assert.equal(body.thinking.type, 'disabled');
  });

  it('普通兼容接口不发送 Go 路由头', async () => {
    const { http, service, ctx } = setup();
    http.enqueueJson(chatCompletion('{"ok":true}'));
    await service.testConnection(testConfig(), ctx);
    assert.equal(http.calls[0]?.options?.headers?.['x-opencode-session'], undefined);
  });
  it('不自动发起，只在显式调用时请求', async () => {
    const { http, service, ctx } = setup();
    assert.equal(http.calls.length, 0);

    http.enqueueJson(chatCompletion('{"ok":true}'));
    const result = await service.testConnection(testConfig(), ctx);

    assert.equal(result.ok, true);
    assert.equal(result.capabilities.structuredOutput, true);
    assert.equal(result.capabilities.streaming, false);
    assert.equal(result.model, 'test-model');
    assert.equal(typeof result.latencyMs, 'number');
    assert.equal(http.calls.length, 1);
  });

  it('401 时不重试并返回 access_denied', async () => {
    const { http, service, ctx, logs } = setup();
    http.enqueueText(JSON.stringify({ error: { message: `bad key ${TEST_SECRET}` } }), 401);

    const result = await service.testConnection(testConfig(), ctx);

    assert.equal(result.ok, false);
    assert.equal(result.error?.error?.code, 'access_denied');
    assert.equal(http.calls.length, 1);
    assert.equal(JSON.stringify(logs.entries).includes(TEST_SECRET), false);
  });

  it('不支持结构化输出时报告 structuredOutput=false', async () => {
    const { http, service, ctx } = setup();
    http.enqueueText(JSON.stringify({ error: { message: 'response_format json_schema not supported' } }), 400);
    http.enqueueJson(chatCompletion('{"ok":true}'));

    const result = await service.testConnection(testConfig(), ctx);

    assert.equal(result.ok, true);
    assert.equal(result.capabilities.structuredOutput, false);
    assert.equal(http.calls.length, 2);
  });

  it('400 但不提结构化输出时，仍用最小请求复测（不打 max_tokens）', async () => {
    const { http, service, ctx } = setup();
    http.enqueueText(JSON.stringify({ error: { message: 'max_tokens is not supported, use max_completion_tokens' } }), 400);
    http.enqueueText(JSON.stringify({ error: { message: 'max_tokens is not supported, use max_completion_tokens' } }), 400);
    http.enqueueJson(chatCompletion('pong'));

    const result = await service.testConnection(testConfig(), ctx);

    assert.equal(result.ok, true, '最小请求应当成功');
    assert.equal(result.capabilities.structuredOutput, false);
    assert.equal(http.calls.length, 3);
    const lastBody = http.calls.at(-1)?.body as Record<string, unknown>;
    assert.equal(lastBody.response_format, undefined, '最小请求不带 response_format');
    assert.equal(lastBody.max_tokens, 128, '连接探测的最小请求也保留输出上限');
    assert.equal(lastBody.temperature, undefined, '最小请求不带 temperature');
    assert.equal(lastBody.model, 'test-model', '最小请求仍带模型');
  });

  it('配置无效时不发请求', async () => {
    const { http, service, ctx } = setup();
    const result = await service.testConnection({ baseUrl: 'http://example.com/v1', model: '' }, ctx);

    assert.equal(result.ok, false);
    assert.equal(result.error?.error?.code, 'unsupported');
    assert.equal(http.calls.length, 0);
  });
});

describe('串行与批量', () => {
  it('并发调用仍然串行（同时在途请求数最大为 1）', async () => {
    const { http, service, ctx } = setup();
    const first = await confirmRequest(
      service,
      structuredRequest({ materials: [{ materialId: 'm1', kind: 'abstract', text: '第一篇材料。' }] }),
      ctx,
    );
    const second = await confirmRequest(
      service,
      structuredRequest({ materials: [{ materialId: 'm2', kind: 'abstract', text: '第二篇材料。' }] }),
      ctx,
    );
    http.enqueue(delayedReply(chatCompletion(OK_CONTENT), 10));
    http.enqueue(delayedReply(chatCompletion(OK_CONTENT), 10));

    const results = await Promise.all([
      service.generateStructured<Record<string, unknown>>(first, ctx),
      service.generateStructured<Record<string, unknown>>(second, ctx),
    ]);

    assert.deepEqual(results.map((item) => item.status), ['success', 'success']);
    assert.equal(http.stats.max, 1);
    assert.equal(http.calls.length, 2);
  });

  it('单条失败重试一次后跳过，其余继续', async () => {
    const { http, service, ctx } = setup();
    const requests: AiStructuredRequest[] = [];
    for (const materialId of ['m1', 'm2', 'm3']) {
      const prepared = structuredRequest({
        materials: [{ materialId, kind: 'abstract', text: `材料 ${materialId} 的正文。` }],
        cacheKey: `note:${materialId}`,
      });
      requests.push(await confirmRequest(service, prepared, ctx));
    }

    http.enqueueJson(chatCompletion(OK_CONTENT));
    http.enqueueJson(chatCompletion('not json'));
    http.enqueueJson(chatCompletion('still not json'));
    http.enqueueJson(chatCompletion(OK_CONTENT));

    const batch = await service.generateBatch<Record<string, unknown>>(requests, ctx);

    assert.equal(batch.items.length, 3);
    assert.equal(batch.items[0]?.status, 'success');
    assert.equal(batch.items[1]?.status, 'failed');
    assert.equal(batch.items[1]?.error?.code, 'invalid_response');
    assert.equal(batch.items[1]?.note, '重试一次后仍失败，已跳过');
    assert.equal(batch.items[2]?.status, 'success');
    assert.equal(batch.succeeded, 2);
    assert.equal(batch.failed, 1);
    assert.equal(batch.cancelled, false);
    assert.equal(http.calls.length, 4);
  });

  it('批量取消后不再发送剩余条目', async () => {
    const { http, service, ctx } = setup();
    const prepared = await confirmRequest(service, structuredRequest(), ctx);
    ctx.cancel();

    const batch = await service.generateBatch([prepared, prepared], ctx);

    assert.equal(batch.cancelled, true);
    assert.equal(batch.items.every((item) => item.status === 'cancelled'), true);
    assert.equal(batch.skipped, 2);
    assert.equal(http.calls.length, 0);
  });

  it('批量用量在缺少数据时为 null', async () => {
    const { http, service, ctx } = setup();
    const prepared = await confirmRequest(
      service,
      structuredRequest({ materials: [{ materialId: 'm1', kind: 'abstract', text: '材料正文。' }] }),
      ctx,
    );
    http.enqueueJson(chatCompletion(OK_CONTENT, { usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    http.enqueueJson(chatCompletion(OK_CONTENT));

    const batch = await service.generateBatch([prepared, prepared], ctx);
    assert.equal(batch.usage.inputTokens, null);
    assert.equal(batch.usage.outputTokens, null);
  });
});

describe('日志脱敏', () => {
  it('日志不含密钥与材料正文', async () => {
    const { http, service, ctx, generate, logs } = setup();
    const secretText = '内部的秘密摘要正文-ZZZ';
    const request = await confirmRequest(
      service,
      structuredRequest({ materials: [{ materialId: 'm1', kind: 'abstract', text: secretText }] }),
      ctx,
    );
    http.enqueueJson(chatCompletion(OK_CONTENT, { usage: { prompt_tokens: 1, completion_tokens: 1 } }));

    const result = await generate(request);
    assert.equal(result.status, 'success');

    const serialized = JSON.stringify(logs.entries);
    assert.ok(logs.entries.length > 0);
    assert.equal(serialized.includes(TEST_SECRET), false);
    assert.equal(serialized.includes(secretText), false);
  });
});
