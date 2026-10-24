import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_DISCOVERY_FILE,
  AGENT_SERVICE_ID,
  createDiscoveryInfo,
  discoveryFilePath,
  serializeDiscoveryInfo,
} from '../../src/agent/discovery.js';

describe('端口发现文件', () => {
  it('写明服务标识、随机端口与"不是 23119 / 8080"的说明', () => {
    const info = createDiscoveryInfo({
      port: 54321,
      instanceId: 'instance-test-1',
      pluginVersion: '0.2.0-dev',
      protocolVersion: '1.0.0',
      mcpProtocolVersion: '2025-06-18',
      now: '2026-01-02T03:04:05.000Z',
    });
    assert.equal(info.service, AGENT_SERVICE_ID);
    assert.equal(info.port, 54321);
    assert.equal(info.url, 'http://127.0.0.1:54321/mcp');
    assert.equal(info.path, '/mcp');
    assert.match(info.note, /23119/);
    assert.match(info.note, /8080/);
    assert.match(info.note, /不代表已授权|不代表已配对|必须先用一次性配对码/);
    assert.ok(!JSON.stringify(info).includes('peagent1.'), '发现文件不得包含凭据');
  });

  it('序列化为可读 JSON，并给出插件数据目录内的路径', () => {
    const info = createDiscoveryInfo({
      port: 55001,
      instanceId: 'instance-test-1',
      pluginVersion: '0.2.0-dev',
      protocolVersion: '1.0.0',
      mcpProtocolVersion: '2025-06-18',
      now: '2026-01-02T03:04:05.000Z',
    });
    const serialized = serializeDiscoveryInfo(info);
    assert.ok(serialized.endsWith('\n'));
    assert.deepEqual(JSON.parse(serialized), info);
    assert.equal(
      discoveryFilePath('C:/Users/demo/Zotero/paper-enricher'),
      `C:/Users/demo/Zotero/paper-enricher/${AGENT_DISCOVERY_FILE}`,
    );
    assert.equal(
      discoveryFilePath('C:/Users/demo/Zotero/paper-enricher/'),
      `C:/Users/demo/Zotero/paper-enricher/${AGENT_DISCOVERY_FILE}`,
    );
  });

  it('拒绝非法端口', () => {
    assert.throws(
      () =>
        createDiscoveryInfo({
          port: 0,
          instanceId: 'x',
          pluginVersion: '1',
          protocolVersion: '1.0.0',
          mcpProtocolVersion: '2025-06-18',
          now: '2026-01-02T03:04:05.000Z',
        }),
      TypeError,
    );
  });
});
