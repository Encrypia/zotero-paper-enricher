import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_PROTOCOL_VERSION,
  isProtocolCompatible,
  validatePairingPermissions,
} from '../../src/contracts/agent.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import {
  AgentAuditWriteError,
  AgentRequestError,
  agentError,
  describeThrown,
  providerErrorToAgentError,
  toAgentError,
} from '../../src/agent/errors.js';
import { createFakeEnrichment, createFakeLibrary, createHarness } from './fakes.js';

describe('错误实例与版本', () => {
  it('非 Error 形状的抛出物也能提取出可读消息（Gecko 常见）', () => {
    // Gecko 抛出的多为 nsIException 或跨 compartment 对象，instanceof Error 为 false。
    assert.equal(describeThrown({ message: 'Zotero.Items.getAll 不存在' }), 'Zotero.Items.getAll 不存在');
    assert.equal(describeThrown({ name: 'NS_ERROR_FAILURE' }), 'NS_ERROR_FAILURE');
    assert.equal(describeThrown('纯字符串错误'), '纯字符串错误');
    assert.equal(describeThrown({}), '未知错误');
    assert.equal(describeThrown(null), '未知错误');

    const mapped = toAgentError({ message: '读取条目失败：权限不足' });
    assert.equal(mapped.code, 'internal');
    assert.match(mapped.message, /权限不足/);
  });
  it('AgentRequestError 保留结构化错误码与非重试语义', () => {
    const error = new AgentRequestError(agentError('conflict', '内容冲突'));
    assert.equal(error.name, 'AgentRequestError');
    assert.equal(error.agentError.code, 'conflict');
    assert.equal(error.agentError.retryable, false);
    const fromUnknown = toAgentError(error);
    assert.equal(fromUnknown.code, 'conflict');
  });

  it('未预期异常归一为 internal，且脱敏消息', () => {
    const fromString = toAgentError('api_key=supersecretvalue12345');
    assert.equal(fromString.code, 'internal');
    assert.ok(!fromString.message.includes('supersecretvalue12345'));
    const fromError = toAgentError(new TypeError('boom'));
    assert.equal(fromError.code, 'internal');
    assert.equal(fromError.message, 'boom');
    const audit = toAgentError(new AgentAuditWriteError('审计写入失败'));
    assert.equal(audit.code, 'internal');
    assert.equal(audit.details?.audit, 'unavailable');
  });

  it('Provider 错误按契约映射为 Agent 错误码', () => {
    assert.equal(
      providerErrorToAgentError({
        code: 'rate_limited',
        message: '限流',
        retryable: false,
        skipProviderForJob: true,
        httpStatus: 429,
        provider: 'crossref',
      }).code,
      'rate_limited',
    );
    assert.equal(
      providerErrorToAgentError({
        code: 'access_denied',
        message: '拒绝',
        retryable: false,
        skipProviderForJob: true,
        httpStatus: 403,
        provider: 'crossref',
      }).code,
      'unauthorized',
    );
    assert.equal(
      providerErrorToAgentError({
        code: 'server_error',
        message: '500',
        retryable: true,
        skipProviderForJob: false,
        httpStatus: 500,
        provider: 'crossref',
      }).retryable,
      true,
    );
    assert.equal(
      providerErrorToAgentError({
        code: 'unsupported',
        message: '未支持',
        retryable: false,
        skipProviderForJob: false,
        httpStatus: null,
        provider: null,
      }).code,
      'not_ready',
    );
  });

  it('协议版本只比较主版本，契约版本可从能力发现读取', async () => {
    assert.match(AGENT_PROTOCOL_VERSION, /^\d+\.\d+\.\d+$/);
    assert.equal(isProtocolCompatible('1.9.3'), true);
    assert.equal(isProtocolCompatible('2.0.0'), false);
    assert.match(CONTRACTS_VERSION, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(validatePairingPermissions(['read', 'fill_missing']), []);

    const harness = await createHarness({
      library: createFakeLibrary(),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const capabilities = await harness.surface.capabilities(client, harness.ctx);
    assert.equal(capabilities.contractsVersion, CONTRACTS_VERSION);
    assert.equal(capabilities.pluginVersion, '0.2.0-dev');
  });

  it('错误响应不包含内部堆栈字段', async () => {
    const harness = await createHarness();
    const { client } = await harness.pair();
    await assert.rejects(
      () => harness.surface.getJob(client, 'job-missing', harness.ctx),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'not_found');
        const serialized = JSON.stringify(error.agentError);
        assert.ok(!serialized.includes('stack'));
        assert.ok(!serialized.includes('at Object'));
        return true;
      },
    );
  });
});
