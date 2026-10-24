import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_PROTOCOL_VERSION,
  AGENT_TOOL_NAMES,
  DEFAULT_AGENT_PERMISSIONS,
  DISABLED_AGENT_PERMISSIONS,
  SELECTION_SNAPSHOT_TTL_MS,
  agentIdempotencyKey,
  checkPermission,
  createSelectionSnapshot,
  enrichmentRequestFingerprint,
  isProtocolCompatible,
  isSnapshotExpired,
  normalizePageSize,
  validatePairingPermissions,
  type AgentClientIdentity,
  type AgentEnrichmentRequest,
} from '../../src/contracts/agent.js';
import { interruptedByRestart } from '../../src/contracts/jobs.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import { fixtureItemRef } from '../../src/contracts/mocks/index.js';

const client = (patch: Partial<AgentClientIdentity> = {}): AgentClientIdentity => ({
  clientId: 'client-1',
  displayName: 'Codex',
  pairedAt: '2026-01-02T03:04:05.000Z',
  permissions: [...DEFAULT_AGENT_PERMISSIONS],
  revokedAt: null,
  ...patch,
});

describe('契约 v1.2.0', () => {
  it('版本号仍为 1.x', () => {
    assert.match(CONTRACTS_VERSION, /^1\./);
    assert.match(AGENT_PROTOCOL_VERSION, /^\d+\.\d+\.\d+$/);
  });

  it('首版工具清单固定，未来工具不混入', () => {
    assert.deepEqual([...AGENT_TOOL_NAMES].slice(0, 3), ['get_capabilities', 'get_selection', 'search_items']);
    assert.equal(AGENT_TOOL_NAMES.includes('revert_operation' as never), false);
  });

  it('默认权限只有 read + fill_missing，危险权限首版不开放', () => {
    assert.deepEqual([...DEFAULT_AGENT_PERMISSIONS], ['read', 'fill_missing']);
    assert.ok(DISABLED_AGENT_PERMISSIONS.includes('delete'));
    assert.ok(DISABLED_AGENT_PERMISSIONS.includes('override'));
    assert.deepEqual(validatePairingPermissions([...DEFAULT_AGENT_PERMISSIONS]), []);
    assert.ok(validatePairingPermissions(['delete']).some((issue) => issue.includes('不开放')));
    assert.ok(validatePairingPermissions(['nope' as never]).some((issue) => issue.includes('未知')));
  });

  it('缺权限或已撤销时不隐式放行', () => {
    assert.equal(checkPermission(client(), 'fill_missing'), null);
    const denied = checkPermission(client({ permissions: ['read'] }), 'fill_missing');
    assert.equal(denied?.code, 'unauthorized');
    const revoked = checkPermission(client({ revokedAt: '2026-02-01T00:00:00.000Z' }), 'read');
    assert.equal(revoked?.code, 'unauthenticated');
  });

  it('选择快照 10 分钟过期，过期后必须重新获取', () => {
    const snapshot = createSelectionSnapshot({
      snapshotId: 's1',
      instanceId: 'inst-1',
      libraryId: 1,
      items: [fixtureItemRef()],
      createdAt: '2026-01-02T03:04:05.000Z',
      selectionVersion: 'v1',
      ignoredCount: 2,
    });
    assert.equal(Date.parse(snapshot.expiresAt) - Date.parse(snapshot.createdAt), SELECTION_SNAPSHOT_TTL_MS);
    assert.equal(snapshot.ignoredCount, 2);
    assert.equal(isSnapshotExpired(snapshot, '2026-01-02T03:10:00.000Z'), false);
    assert.equal(isSnapshotExpired(snapshot, '2026-01-02T03:14:06.000Z'), true);
  });

  it('拒绝非法快照时间', () => {
    assert.throws(
      () =>
        createSelectionSnapshot({
          snapshotId: 's1',
          instanceId: 'i',
          libraryId: 1,
          items: [],
          createdAt: '2026',
          selectionVersion: 'v1',
        }),
      TypeError,
    );
  });

  it('协议版本只比较主版本号', () => {
    assert.equal(isProtocolCompatible('1.9.9'), true);
    assert.equal(isProtocolCompatible('2.0.0'), false);
  });

  it('幂等键绑定客户端与实例，同请求同键、不同内容指纹不同', () => {
    assert.equal(agentIdempotencyKey('c1', 'i1', 'r1'), 'agent:c1:i1:r1');
    const base: AgentEnrichmentRequest = {
      requestId: 'r1',
      snapshotId: null,
      items: [fixtureItemRef({ itemKey: 'B' }), fixtureItemRef({ itemKey: 'A' })],
      fields: ['abstract', 'fulltext'],
      strategy: 'fill_missing',
      dryRun: false,
    };
    const reordered: AgentEnrichmentRequest = {
      ...base,
      items: [fixtureItemRef({ itemKey: 'A' }), fixtureItemRef({ itemKey: 'B' })],
      fields: ['fulltext', 'abstract'],
    };
    assert.equal(enrichmentRequestFingerprint(base), enrichmentRequestFingerprint(reordered));
    assert.notEqual(
      enrichmentRequestFingerprint(base),
      enrichmentRequestFingerprint({ ...base, fields: ['abstract'] }),
    );
    assert.notEqual(enrichmentRequestFingerprint(base), enrichmentRequestFingerprint({ ...base, dryRun: true }));
  });

  it('分页大小有默认值与上限', () => {
    assert.equal(normalizePageSize(null), 50);
    assert.equal(normalizePageSize(0), 50);
    assert.equal(normalizePageSize(10), 10);
    assert.equal(normalizePageSize(10_000), 200);
  });

  it('进程重启中断标记为 cancelled 原因 process_restart，不是 failed', () => {
    const interruption = interruptedByRestart(7, '2026-01-02T03:04:05.000Z');
    assert.equal(interruption.reason, 'process_restart');
    assert.equal(interruption.completedCount, 7);
  });
});
