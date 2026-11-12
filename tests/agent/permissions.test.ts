import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_AGENT_PERMISSIONS, validatePairingPermissions } from '../../src/contracts/agent.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import { AgentRequestError } from '../../src/agent/errors.js';
import { CREDENTIAL_TOKEN_PREFIX, parseCredentialToken } from '../../src/agent/pairing.js';
import { createAgentRuntime } from '../../src/agent/surface.js';
import {
  createFakeEnrichment,
  createFakeLibrary,
  createHarness,
  createMemoryClientStore,
  createMemoryCredentialVault,
  libraryEntry,
} from './fakes.js';
import { startRequest } from './request-helpers.js';
import { createNullLogger } from '../../src/contracts/logging.js';

describe('权限与撤销', () => {
  it('默认授予 read + fill_missing + write_collection，首版禁用权限被拒绝', async () => {
    assert.deepEqual([...DEFAULT_AGENT_PERMISSIONS], ['read', 'fill_missing', 'write_collection']);
    assert.deepEqual(validatePairingPermissions(DEFAULT_AGENT_PERMISSIONS), []);
    for (const disabled of ['override', 'delete', 'ai_budget', 'revert'] as const) {
      assert.equal(validatePairingPermissions([disabled]).length, 1);
    }

    const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
    assert.throws(
      () => harness.runtime.auth.createPairingCode({ permissions: ['read', 'override'] }),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'invalid_request');
        return true;
      },
    );
  });

  it('只有 read 的客户端不能提交补缺', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const code = harness.runtime.auth.createPairingCode({ permissions: ['read'] });
    const paired = await harness.runtime.auth.pair({ code: code.code, displayName: '只读客户端' });
    assert.equal(paired.ok, true);
    assert.ok(paired.client);
    const readOnly = paired.client;

    const selection = await harness.surface.getSelection(readOnly, null, harness.ctx);
    assert.equal(selection.status, 'success');

    await assert.rejects(
      () => harness.surface.startEnrichment(readOnly, startRequest({ requestId: 'req-ro' }), harness.ctx),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'unauthorized');
        assert.equal(error.agentError.details?.required, 'fill_missing');
        return true;
      },
    );
  });

  it('客户端自报名称与 clientId 分开存储', async () => {
    const harness = await createHarness();
    const { client } = await harness.pair('我自己起的名字');
    assert.equal(client.displayName, '我自己起的名字');
    assert.notEqual(client.clientId, client.displayName);
    assert.match(client.clientId, /^client-/);
    const stored = await harness.clients.get(client.clientId);
    assert.equal(stored?.displayName, '我自己起的名字');
  });

  it('撤销后凭据失效，能力面拒绝调用', async () => {
    const harness = await createHarness({
      library: createFakeLibrary(),
      enrichment: createFakeEnrichment(),
    });
    const { client, token } = await harness.pair();
    assert.ok(await harness.runtime.auth.authenticate(token));

    const revoked = await harness.runtime.auth.revoke(client.clientId);
    assert.ok(revoked?.revokedAt);
    assert.equal(await harness.runtime.auth.authenticate(token), null);
    assert.equal(await harness.credentials.resolve(client.clientId), null);

    await assert.rejects(
      () => harness.surface.capabilities(revoked, harness.ctx),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'unauthenticated');
        return true;
      },
    );
  });

  it('伪造或篡改的凭据无法通过认证', async () => {
    const harness = await createHarness();
    const { client, token } = await harness.pair();
    const parsed = parseCredentialToken(token);
    assert.ok(parsed);
    assert.equal(parsed.clientId, client.clientId);
    assert.ok(token.startsWith(`${CREDENTIAL_TOKEN_PREFIX}.`));

    assert.equal(await harness.runtime.auth.authenticate(null), null);
    assert.equal(await harness.runtime.auth.authenticate('peagent1.bad.token'), null);
    assert.equal(await harness.runtime.auth.authenticate(`${token}x`), null);
    assert.equal(
      await harness.runtime.auth.authenticate(`peagent1.${client.clientId}.${'A'.repeat(32)}`),
      null,
    );
  });

  it('审计设置不能由客户端请求参数改变（只在用户设置里）', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
      auditOnFailure: 'block',
    });
    const { client } = await harness.pair();
    const store = harness.activity as unknown as { failEventWrites: number };
    store.failEventWrites = 5;

    await assert.rejects(
      () =>
        harness.surface.startEnrichment(
          client,
          { ...startRequest({ requestId: 'req-audit-bypass' }), allowAuditSkip: true } as never,
          harness.ctx,
        ),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'internal');
        assert.equal(error.agentError.details?.canContinueWithUserApproval, true);
        return true;
      },
    );
  });

  it('认证失败时不泄露已配对客户端列表', async () => {
    const clients = createMemoryClientStore();
    const credentials = createMemoryCredentialVault();
    const runtime = createAgentRuntime({
      instanceId: 'instance-test-1',
      pluginVersion: '0.2.0-dev',
      contractsVersion: CONTRACTS_VERSION,
      jobs: {
        async save() {
          /* 不落盘 */
        },
        async get() {
          return null;
        },
        async findByKey() {
          return null;
        },
        async list() {
          return [];
        },
      },
      activity: {
        async appendEvent() {
          /* 不落盘 */
        },
        async appendOperation() {
          /* 不落盘 */
        },
        async queryEvents() {
          return { items: [], nextCursor: null };
        },
        async queryOperations() {
          return { items: [], nextCursor: null };
        },
      },
      clients,
      credentials,
      logger: createNullLogger(),
    });
    const code = runtime.auth.createPairingCode();
    await runtime.auth.pair({ code: code.code, displayName: 'A' });
    assert.equal(await runtime.auth.authenticate('peagent1.nobody.AAAAAAAAAAAAAAAA'), null);
    assert.equal((await runtime.auth.listClients()).length, 1);
  });
});
