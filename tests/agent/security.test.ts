import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AGENT_SERVICE_ID } from '../../src/agent/discovery.js';
import { createAgentHttpHandler } from '../../src/agent/http.js';
import { createAgentSessionStore } from '../../src/agent/rpc.js';
import { createMemoryTransport } from '../../src/agent/transport.js';
import { createNullLogger } from '../../src/contracts/logging.js';
import { createFakeEnrichment, createFakeLibrary, createHarness, libraryEntry } from './fakes.js';
import { bodyOf, createHttpHarness } from './transport-helpers.js';

describe('本机 HTTP 安全边界', () => {
  async function setup(options: Parameters<typeof createHttpHarness>[1] = {}) {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client, token } = await harness.pair();
    const http = createHttpHarness(harness, options);
    return { harness, client, token, http };
  }

  const initialize = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  };

  it('无 Origin 的获准本机客户端可以调用', async () => {
    const { http, token } = await setup();
    const response = await http.post(token, initialize);
    assert.equal(response.status, 200);
    assert.ok(response.headers['mcp-session-id']);
    assert.equal(bodyOf(response).result !== undefined, true);
  });

  it('恶意网页 Origin 被拒绝，即使带有效凭据', async () => {
    const { http, token, harness } = await setup();
    const before = (harness.activity as unknown as { events: unknown[] }).events.length;
    const response = await http.post(token, initialize, { origin: 'https://evil.example' });
    assert.equal(response.status, 403);
    assert.equal(bodyOf(response).error?.data.code, 'unauthorized');
    const after = (harness.activity as unknown as { events: unknown[] }).events.length;
    assert.equal(after, before, '被拒绝的请求不应产生审计事件');
  });

  it('Origin: null 与空 Origin 同样被拒绝', async () => {
    const { http, token } = await setup();
    assert.equal((await http.post(token, initialize, { origin: 'null' })).status, 403);
    assert.equal((await http.post(token, initialize, { origin: '' })).status, 403);
  });

  it('用户显式加入允许清单的本地网页来源可用', async () => {
    const { http, token } = await setup({ allowedOrigins: ['http://127.0.0.1:4321'] });
    const response = await http.post(token, initialize, { origin: 'http://127.0.0.1:4321' });
    assert.equal(response.status, 200);
  });

  it('Host 非回环或端口不符被拒绝', async () => {
    const { http, token } = await setup();
    assert.equal((await http.post(token, initialize, { host: 'evil.example:7788' })).status, 403);
    assert.equal((await http.post(token, initialize, { host: '127.0.0.1:9999' })).status, 403);
    assert.equal((await http.post(token, initialize, { host: '' })).status, 403);
  });

  it('缺少凭据返回 401，并说明 localhost 不等于授权', async () => {
    const { http } = await setup();
    const response = await http.post(null, initialize);
    assert.equal(response.status, 401);
    assert.ok(response.headers['www-authenticate']);
    assert.match(bodyOf(response).error?.message ?? '', /localhost/);
    assert.equal(bodyOf(response).error?.data.code, 'unauthenticated');
  });

  it('伪造凭据返回 401', async () => {
    const { http } = await setup();
    const response = await http.post('peagent1.client-fake.AAAAAAAAAAAAAAAA', initialize);
    assert.equal(response.status, 401);
  });

  it('超大请求体返回 413', async () => {
    const { http, token } = await setup({ maxBodyBytes: 64 });
    const response = await http.post(token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_capabilities', arguments: {}, padding: 'x'.repeat(200) },
    });
    assert.equal(response.status, 413);
    assert.equal(bodyOf(response).error?.data.code, 'invalid_request');
  });

  it('超过速率上限返回 429 并给出 Retry-After', async () => {
    const { http, token } = await setup({ requestsPerMinute: 1, burst: 1 });
    const first = await http.post(token, { jsonrpc: '2.0', id: 1, method: 'ping' });
    assert.equal(first.status, 200);
    const second = await http.post(token, { jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.equal(second.status, 429);
    assert.ok(second.headers['retry-after']);
    assert.equal(bodyOf(second).error?.data.code, 'rate_limited');
  });

  it('健康检查不泄露凭据信息', async () => {
    const { http } = await setup();
    const response = await http.get('/health');
    assert.equal(response.status, 200);
    const body = JSON.parse(response.body) as Record<string, unknown>;
    assert.equal(body.service, AGENT_SERVICE_ID);
    assert.equal(body.ok, true);
    assert.equal(body.instanceId, undefined);
  });

  it('GET /mcp 返回 405（不提供服务端推送 SSE）', async () => {
    const { http, token } = await setup();
    const response = await http.get('/mcp', { authorization: `Bearer ${token}` });
    assert.equal(response.status, 405);
    assert.match(bodyOf(response).error?.message ?? '', /SSE/);
  });

  it('未知路径、错误 Content-Type 与坏 JSON 都有结构化响应', async () => {
    const { http, token } = await setup();
    assert.equal((await http.get('/other')).status, 404);
    const wrongType = await http.post(token, initialize, { 'content-type': 'text/plain' });
    assert.equal(wrongType.status, 415);

    const badJson = await http.post(token, '{ not json');
    assert.equal(badJson.status, 400);
    const body = bodyOf(badJson) as unknown as { error: { code: number } };
    assert.equal(body.error.code, -32700);
  });

  it('MCP 会话：非法会话 404，DELETE 可终止会话', async () => {
    const { http, token } = await setup();
    const init = await http.post(token, initialize);
    const sessionId = init.headers['mcp-session-id'];
    assert.ok(sessionId);

    const badSession = await http.post(token, initialize, { 'mcp-session-id': 'sess-forged' });
    assert.equal(badSession.status, 404);

    const okSession = await http.post(
      token,
      { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      { 'mcp-session-id': sessionId },
    );
    assert.equal(okSession.status, 200);

    const deleted = await http.handle({
      method: 'DELETE',
      path: '/mcp',
      headers: { host: `127.0.0.1:${http.port}`, 'mcp-session-id': sessionId },
      body: null,
    });
    assert.equal(deleted.status, 204);
    const afterDelete = await http.post(
      token,
      { jsonrpc: '2.0', id: 4, method: 'tools/list' },
      { 'mcp-session-id': sessionId },
    );
    assert.equal(afterDelete.status, 404);
  });

  it('不支持的 MCP 协议头版本返回 protocol_mismatch', async () => {
    const { http, token } = await setup();
    const response = await http.post(token, initialize, { 'mcp-protocol-version': '2099-01-01' });
    assert.equal(response.status, 400);
    assert.equal(bodyOf(response).error?.data.code, 'protocol_mismatch');
  });

  it('OPTIONS 与不支持的 HTTP 方法被拒绝', async () => {
    const { http, token } = await setup();
    const options = await http.handle({
      method: 'OPTIONS',
      path: '/mcp',
      headers: { host: '127.0.0.1:7788', authorization: `Bearer ${token}` },
      body: null,
    });
    assert.equal(options.status, 405);
  });

  it('/rpc 与 /mcp 行为一致', async () => {
    const { http, token } = await setup();
    const response = await http.handle({
      method: 'POST',
      path: '/rpc',
      headers: {
        host: '127.0.0.1:7788',
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(response.status, 200);
  });

  it('可注入传输适配器：内存实现走同一 handler，未启动时拒绝请求', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { token } = await harness.pair();
    const sessions = createAgentSessionStore({ now: () => harness.clock.now() });
    const handler = createAgentHttpHandler({
      runtime: harness.runtime,
      sessions,
      logger: createNullLogger(),
      now: () => harness.clock.now(),
      security: { expectedPort: 7799 },
    });
    const transport = createMemoryTransport({ port: 7799 });

    const beforeStart = await transport.request({
      method: 'POST',
      path: '/mcp',
      headers: { host: '127.0.0.1:7799' },
      body: '{}',
    });
    assert.equal(beforeStart.status, 503);

    transport.start(handler);
    assert.equal(transport.isListening(), true);
    const response = await transport.request({
      method: 'POST',
      path: '/mcp',
      headers: {
        host: '127.0.0.1:7799',
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(response.status, 200);

    transport.stop();
    assert.equal(transport.isListening(), false);
  });
});
