import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_FUTURE_TOOL_NAMES,
  AGENT_TOOL_NAMES,
  AGENT_PROTOCOL_VERSION,
} from '../../src/contracts/agent.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import { AGENT_SERVICE_ID } from '../../src/agent/discovery.js';
import { IMPLEMENTED_TOOL_DEFINITIONS } from '../../src/agent/tools.js';
import { MCP_PROTOCOL_VERSION } from '../../src/agent/rpc.js';
import { createFakeEnrichment, createFakeLibrary, createHarness, libraryEntry } from './fakes.js';
import { createRpcHarness } from './transport-helpers.js';

describe('协议一致性（JSON-RPC / MCP）', () => {
  it('initialize 返回 MCP 版本、工具能力与服务标识', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry()] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const rpc = createRpcHarness(harness, client);

    const outcome = await rpc.call({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    });
    assert.equal(outcome.status, 200);
    assert.ok(outcome.sessionId);
    const body = JSON.parse(outcome.body ?? '{}') as {
      result: {
        protocolVersion: string;
        capabilities: { tools: { listChanged: boolean } };
        serverInfo: { name: string; version: string };
        agent: { protocolVersion: string; contractsVersion: string; instanceId: string };
      };
    };
    assert.equal(body.result.protocolVersion, MCP_PROTOCOL_VERSION);
    assert.equal(body.result.capabilities.tools.listChanged, false);
    assert.equal(body.result.serverInfo.name, AGENT_SERVICE_ID);
    assert.equal(body.result.agent.protocolVersion, AGENT_PROTOCOL_VERSION);
    assert.equal(body.result.agent.contractsVersion, CONTRACTS_VERSION);
    assert.equal(body.result.agent.instanceId, 'instance-test-1');
  });

  it('tools/list 与 get_capabilities 的工具集合一致', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry()] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const rpc = createRpcHarness(harness, client);

    const listed = await rpc.call({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = (JSON.parse(listed.body ?? '{}') as { result: { tools: { name: string; inputSchema: unknown }[] } })
      .result.tools;
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      [...AGENT_TOOL_NAMES].sort(),
    );
    for (const tool of tools) assert.equal(typeof tool.inputSchema, 'object');
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      IMPLEMENTED_TOOL_DEFINITIONS.map((definition) => definition.name).sort(),
    );
    for (const future of AGENT_FUTURE_TOOL_NAMES) {
      assert.ok(!tools.some((tool) => tool.name === future), `${future} 首版不应可调用`);
    }
  });

  it('tools/call 与直接方法调用返回同一结构', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const rpc = createRpcHarness(harness, client);

    const viaToolsCall = await rpc.call({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_capabilities', arguments: {} },
    });
    const direct = await rpc.call({ jsonrpc: '2.0', id: 4, method: 'get_capabilities' });
    const callResult = JSON.parse(viaToolsCall.body ?? '{}') as {
      result: { structuredContent: { status: string; value: unknown }; isError: boolean; content: { type: string; text: string }[] };
    };
    const directResult = JSON.parse(direct.body ?? '{}') as { result: { status: string; value: unknown } };

    assert.equal(callResult.result.isError, false);
    assert.equal(callResult.result.content[0]?.type, 'text');
    assert.equal(callResult.result.structuredContent.status, 'success');
    assert.deepEqual(callResult.result.structuredContent.value, directResult.result.value);
  });

  it('未知方法与不可用工具给出结构化错误', async () => {
    const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
    const { client } = await harness.pair();
    const rpc = createRpcHarness(harness, client);

    const unknown = await rpc.call({ jsonrpc: '2.0', id: 5, method: 'blanket.overwrite' });
    const unknownBody = JSON.parse(unknown.body ?? '{}') as { error: { code: number; data: { code: string } } };
    assert.equal(unknownBody.error.code, -32601);
    assert.equal(unknownBody.error.data.code, 'invalid_request');

    const future = await rpc.call({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'get_text_chunks', arguments: { item: { libraryId: 1, itemKey: 'BIB00001' } } },
    });
    const futureBody = JSON.parse(future.body ?? '{}') as { error: { code: number; data: { code: string } } };
    assert.equal(futureBody.error.code, -32003);
    assert.equal(futureBody.error.data.code, 'not_ready');
  });

  it('通知（无 id）返回 202 且无响应体', async () => {
    const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
    const { client } = await harness.pair();
    const rpc = createRpcHarness(harness, client);
    const outcome = await rpc.call({ jsonrpc: '2.0', method: 'ping' });
    assert.equal(outcome.status, 202);
    assert.equal(outcome.body, null);
  });

  it('批量数组与错误信封被拒绝', async () => {
    const harness = await createHarness();
    const rpc = createRpcHarness(harness);
    const batch = await rpc.call([{ jsonrpc: '2.0', id: 1, method: 'ping' }]);
    assert.equal(batch.status, 400);
    const batchBody = JSON.parse(batch.body ?? '{}') as { error: { code: number; data: { code: string } } };
    assert.equal(batchBody.error.code, -32602);
    assert.equal(batchBody.error.data.code, 'invalid_request');

    const wrongVersion = await rpc.call({ jsonrpc: '1.0', id: 1, method: 'ping' });
    assert.equal(wrongVersion.status, 400);

    const arrayParams = await rpc.call({ jsonrpc: '2.0', id: 1, method: 'ping', params: [1, 2] });
    assert.equal(arrayParams.status, 400);
  });

  it('协议版本不兼容时给出结构化 protocol_mismatch', async () => {
    const harness = await createHarness();
    const { client } = await harness.pair();
    const rpc = createRpcHarness(harness, client);
    const outcome = await rpc.call({
      jsonrpc: '2.0',
      id: 7,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    const body = JSON.parse(outcome.body ?? '{}') as {
      error: { code: number; data: { code: string; details: { supported?: string[] } } };
    };
    assert.equal(body.error.data.code, 'protocol_mismatch');
    assert.deepEqual(body.error.data.details.supported, [MCP_PROTOCOL_VERSION]);
  });

  it('未认证调用返回 unauthenticated，且不回显内部细节', async () => {
    const harness = await createHarness();
    const rpc = createRpcHarness(harness, null);
    const outcome = await rpc.call({ jsonrpc: '2.0', id: 8, method: 'tools/list' });
    assert.equal(outcome.status, 401);
    const body = JSON.parse(outcome.body ?? '{}') as {
      error: { code: number; message: string; data: { code: string } };
    };
    assert.equal(body.error.data.code, 'unauthenticated');
    assert.ok(!JSON.stringify(body).includes('stack'));
    assert.ok(!JSON.stringify(body).includes('at Object'));
  });

  it('工具失败以 isError 结果返回，而不是协议错误', async () => {
    const library = createFakeLibrary({ entries: [], failure: 'failed' });
    const harness = await createHarness({ library, enrichment: createFakeEnrichment() });
    const { client } = await harness.pair();
    const rpc = createRpcHarness(harness, client);
    const outcome = await rpc.call({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'search_items', arguments: { text: 'anything' } },
    });
    const body = JSON.parse(outcome.body ?? '{}') as {
      result: { isError: boolean; structuredContent: { status: string; error: { code: string } } };
    };
    assert.equal(body.result.isError, true);
    assert.equal(body.result.structuredContent.status, 'failed');
    assert.equal(body.result.structuredContent.error.code, 'unknown');
  });

  it('协议版本符合 semver，工具名稳定', async () => {
    assert.match(AGENT_PROTOCOL_VERSION, /^\d+\.\d+\.\d+$/);
    assert.equal(AGENT_TOOL_NAMES.length, 12);
    const harness = await createHarness();
    assert.equal(harness.runtime.config.protocolVersion, AGENT_PROTOCOL_VERSION);
  });
});
