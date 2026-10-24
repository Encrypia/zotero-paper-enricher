import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PAIRING_CODE_TTL_MS } from '../../src/contracts/agent.js';
import { createNullLogger } from '../../src/contracts/logging.js';
import { createMemorySink, createLogger } from '../../src/core/index.js';
import { createAgentAuthenticator } from '../../src/agent/pairing.js';
import { createHarness, createMemoryClientStore, createMemoryCredentialVault } from './fakes.js';

describe('配对码与凭据', () => {
  it('配对码一次性，第二次使用失败', async () => {
    const harness = await createHarness();
    const code = harness.runtime.auth.createPairingCode();
    assert.equal(harness.runtime.auth.pendingPairingCodeCount(), 1);

    const first = await harness.runtime.auth.pair({ code: code.code, displayName: '第一个' });
    assert.equal(first.ok, true);
    assert.equal(harness.runtime.auth.pendingPairingCodeCount(), 0);

    const second = await harness.runtime.auth.pair({ code: code.code, displayName: '第二个' });
    assert.equal(second.ok, false);
    assert.equal(second.error?.code, 'unauthenticated');
    assert.equal(second.token, null);
  });

  it('配对码 5 分钟后过期', async () => {
    const harness = await createHarness();
    const code = harness.runtime.auth.createPairingCode();
    harness.clock.advance(PAIRING_CODE_TTL_MS + 1);
    const result = await harness.runtime.auth.pair({ code: code.code, displayName: '迟到者' });
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, 'invalid_request');
    assert.match(result.error?.message ?? '', /过期/);
    assert.equal(harness.runtime.auth.pendingPairingCodeCount(), 0);
  });

  it('用户输入可带分隔符且大小写不敏感', async () => {
    const harness = await createHarness();
    const code = harness.runtime.auth.createPairingCode();
    const messy = code.code.toLowerCase().replace('-', ' ');
    const result = await harness.runtime.auth.pair({ code: messy, displayName: '大小写' });
    assert.equal(result.ok, true);
  });

  it('未知配对码失败，连续失败会短暂锁定', async () => {
    const clock = { now: () => new Date().toISOString(), advance(): void {} };
    const auth = createAgentAuthenticator({
      clients: createMemoryClientStore(),
      credentials: createMemoryCredentialVault(),
      logger: createNullLogger(),
      now: clock.now,
      maxFailures: 2,
      lockoutMs: 30_000,
    });
    const first = await auth.pair({ code: 'WRONG-CODE', displayName: 'x' });
    assert.equal(first.error?.code, 'unauthenticated');
    const second = await auth.pair({ code: 'WRONG-CODE', displayName: 'x' });
    assert.equal(second.error?.code, 'unauthenticated');
    const third = await auth.pair({ code: 'WRONG-CODE', displayName: 'x' });
    assert.equal(third.error?.code, 'rate_limited');
    assert.equal(third.error?.retryable, true);
    assert.ok((third.error?.details?.retryAfterMs as number) > 0);
  });

  it('客户端名称被清洗且不作为凭据', async () => {
    const harness = await createHarness();
    const code = harness.runtime.auth.createPairingCode();
    const result = await harness.runtime.auth.pair({ code: code.code, displayName: '  恶意\u0000名称\n  ' });
    assert.ok(result.client);
    assert.equal(result.client.displayName, '恶意名称');
    assert.notEqual(result.client.clientId, result.client.displayName);

    const empty = await harness.runtime.auth.pair({
      code: harness.runtime.auth.createPairingCode().code,
      displayName: null,
    });
    assert.equal(empty.client?.displayName, '未命名客户端');
  });

  it('配对日志不包含凭据本体', async () => {
    const sink = createMemorySink();
    const auth = createAgentAuthenticator({
      clients: createMemoryClientStore(),
      credentials: createMemoryCredentialVault(),
      logger: createLogger({ sink, scope: 'agent', level: 'debug' }),
    });
    const code = auth.createPairingCode();
    const result = await auth.pair({ code: code.code, displayName: '日志测试' });
    assert.ok(result.token);
    const serialized = JSON.stringify(sink.entries);
    assert.ok(!serialized.includes(result.token), '日志不得出现完整凭据');
    const secret = result.token.split('.')[2];
    assert.ok(secret);
    assert.ok(!serialized.includes(secret), '日志不得出现密钥本体');
    assert.ok(!serialized.includes(code.code), '日志不得记录配对码');
  });

  it('撤销移除密钥并保留元数据以便审计', async () => {
    const harness = await createHarness();
    const { client } = await harness.pair();
    const revoked = await harness.runtime.auth.revoke(client.clientId);
    assert.equal(revoked?.revokedAt !== null, true);
    const stored = await harness.clients.get(client.clientId);
    assert.equal(stored?.revokedAt !== null, true);
    assert.equal(await harness.credentials.resolve(client.clientId), null);
    const clients = await harness.runtime.auth.listClients();
    assert.equal(clients.length, 1);
  });
});
