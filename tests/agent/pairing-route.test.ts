import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentPairingDecider, AgentPairingRequest } from '../../src/agent/http.js';
import { createFakeEnrichment, createFakeLibrary, createHarness } from './fakes.js';
import { createHttpHarness } from './transport-helpers.js';

/**
 * 自助配对路由 `POST /pair`。
 *
 * 目的：客户端不必先拿到密钥；由本机用户在 Zotero 弹框里点「允许」后，
 * 服务端才签发一次凭据。默认必须确认，自动放行只能由用户显式开启。
 */

interface PairResponse {
  ok?: boolean;
  token?: string;
  clientId?: string;
  permissions?: string[];
  error?: { message: string; data?: { code: string } };
}

function body(result: { body: string }): PairResponse {
  return JSON.parse(result.body || '{}') as PairResponse;
}

/** 造一个"同意"的决策器：真的走一遍 createPairingCode → pair。 */
function approving(harness: { runtime: { auth: any } }): AgentPairingDecider {
  return async () => {
    const code = harness.runtime.auth.createPairingCode({ permissions: ['read', 'write_collection'] });
    const paired = await harness.runtime.auth.pair({ code: code.code, displayName: 'codex' });
    return {
      granted: true,
      clientId: paired.client!.clientId,
      token: paired.token!,
      permissions: paired.client!.permissions,
    };
  };
}

function denying(reason = '用户拒绝了配对请求'): AgentPairingDecider {
  return async () => ({ granted: false, reason });
}

async function pairRequest(
  http: ReturnType<typeof createHttpHarness>,
  overrides: { method?: string; contentType?: string; origin?: string; body?: string } = {},
) {
  const headers: Record<string, string> = {
    host: `127.0.0.1:${http.port}`,
    'content-type': overrides.contentType ?? 'application/json',
  };
  if (overrides.origin) headers.origin = overrides.origin;
  return http.handle({
    method: overrides.method ?? 'POST',
    path: '/pair',
    headers,
    body: overrides.body ?? JSON.stringify({ clientName: 'codex' }),
    remoteAddress: '127.0.0.1',
  });
}

describe('自助配对路由', () => {
  it('未开放自助配对时返回 404，引导去界面生成配对码', async () => {
    const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
    const http = createHttpHarness(harness);
    const response = await pairRequest(http);
    assert.equal(response.status, 404);
    assert.match(body(response).error?.message ?? '', /配对码/);
  });

  it('用户同意后返回一次性凭据，且该凭据可以直接鉴权', async () => {
    const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
    const http = createHttpHarness(harness, { pairingDecider: approving(harness) });
    const response = await pairRequest(http);
    assert.equal(response.status, 200, body(response).error?.message);
    const payload = body(response);
    assert.ok(payload.token?.startsWith('peagent1.'));
    assert.ok(payload.clientId);
    assert.deepEqual(payload.permissions, ['read', 'write_collection']);

    // 拿到的凭据必须真的能调用。
    const listed = await http.post(payload.token!, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(listed.status, 200);
  });

  it('用户拒绝时返回 403，且不签发任何凭据', async () => {
    const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
    const http = createHttpHarness(harness, { pairingDecider: denying() });
    const response = await pairRequest(http);
    assert.equal(response.status, 403);
    assert.equal(body(response).token, undefined);
    assert.match(body(response).error?.message ?? '', /拒绝/);
  });

  it('把客户端名称与来源地址原样交给决策器，便于确认框展示', async () => {
    const seen: AgentPairingRequest[] = [];
    const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
    const http = createHttpHarness(harness, {
      pairingDecider: async (request) => {
        seen.push(request);
        return { granted: false, reason: '测试拒绝' };
      },
    });
    await pairRequest(http, { body: JSON.stringify({ clientName: 'DeepSeek Harness' }) });
    assert.equal(seen[0]?.clientName, 'DeepSeek Harness');
    assert.equal(seen[0]?.remoteAddress, '127.0.0.1');
    assert.ok(seen[0]?.requestedAt);
  });

  it('网页来源仍被拒绝：不能靠 /pair 绕过 Origin 检查', async () => {
    const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
    const http = createHttpHarness(harness, { pairingDecider: denying('不应被调用') });
    const response = await pairRequest(http, { origin: 'https://evil.example' });
    assert.equal(response.status, 403);
    assert.equal(body(response).token, undefined);
  });

  it('非 POST 与非 JSON 请求被拒绝', async () => {
    const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
    const http = createHttpHarness(harness, { pairingDecider: denying('不应被调用') });
    assert.equal((await pairRequest(http, { method: 'GET' })).status, 405);
    assert.equal((await pairRequest(http, { contentType: 'text/plain', body: 'hello' })).status, 415);
  });

  it('配对请求按来源限流，避免本机程序反复骚扰用户', async () => {
    const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
    const http = createHttpHarness(harness, { pairingDecider: denying('拒绝'), burst: 2, requestsPerMinute: 1 });
    const first = await pairRequest(http);
    const second = await pairRequest(http);
    const third = await pairRequest(http);
    assert.equal(first.status, 403);
    assert.equal(second.status, 403);
    assert.equal(third.status, 429);
    assert.match(body(third).error?.message ?? '', /频繁/);
  });
});
