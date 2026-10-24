import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agentIdempotencyKey } from '../../src/contracts/agent.js';
import { AgentRequestError } from '../../src/agent/errors.js';
import {
  createAgentIdempotencyRequest,
  startRequest,
} from './request-helpers.js';
import { createFakeEnrichment, createFakeLibrary, createHarness, libraryEntry, mustSucceed } from './fakes.js';

describe('幂等与重放', () => {
  it('幂等键按契约 agentIdempotencyKey 生成', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        createAgentIdempotencyRequest({ requestId: 'req-key-1' }),
        harness.ctx,
      ),
    );
    const record = await harness.jobs.get(accepted.jobId);
    assert.equal(
      record?.idempotencyKey,
      agentIdempotencyKey(client.clientId, 'instance-test-1', 'req-key-1'),
    );
    assert.equal(record?.instanceId, 'instance-test-1');
    await harness.runtime.whenIdle();
  });

  it('同一 requestId 重发返回原任务，不重复执行', async () => {
    const enrichment = createFakeEnrichment();
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment,
    });
    const { client } = await harness.pair();
    const request = createAgentIdempotencyRequest({ requestId: 'req-idem-1' });

    const first = mustSucceed(await harness.surface.startEnrichment(client, request, harness.ctx));
    await harness.runtime.whenIdle();
    assert.equal(enrichment.calls.length, 1);

    const second = mustSucceed(await harness.surface.startEnrichment(client, request, harness.ctx));
    assert.equal(second.jobId, first.jobId);
    assert.equal(second.acceptedAt, first.acceptedAt);
    await harness.runtime.whenIdle();
    assert.equal(enrichment.calls.length, 1, '重放不得重复执行');
  });

  it('同键不同内容报 conflict', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const request = createAgentIdempotencyRequest({ requestId: 'req-idem-2' });
    const first = mustSucceed(await harness.surface.startEnrichment(client, request, harness.ctx));
    await harness.runtime.whenIdle();

    await assert.rejects(
      () =>
        harness.surface.startEnrichment(
          client,
          { ...request, fields: ['abstract', 'fulltext'] },
          harness.ctx,
        ),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'conflict');
        assert.equal(error.agentError.details?.jobId, first.jobId);
        return true;
      },
    );
  });

  it('不同客户端的相同 requestId 互不干扰', async () => {
    const enrichment = createFakeEnrichment();
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment,
    });
    const first = await harness.pair('第一个客户端');
    const second = await harness.pair('第二个客户端');
    const request = createAgentIdempotencyRequest({ requestId: 'req-shared' });

    const a = mustSucceed(await harness.surface.startEnrichment(first.client, request, harness.ctx));
    const b = mustSucceed(await harness.surface.startEnrichment(second.client, request, harness.ctx));
    assert.notEqual(a.jobId, b.jobId);
    await harness.runtime.whenIdle();
    assert.equal(enrichment.calls.length, 2);
  });

  it('超过 24 小时的幂等记录视为新请求', async () => {
    const enrichment = createFakeEnrichment();
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment,
    });
    const { client } = await harness.pair();
    const request = createAgentIdempotencyRequest({ requestId: 'req-ttl' });

    const first = mustSucceed(await harness.surface.startEnrichment(client, request, harness.ctx));
    await harness.runtime.whenIdle();
    harness.clock.advance(24 * 60 * 60_000 + 1);
    const second = mustSucceed(await harness.surface.startEnrichment(client, request, harness.ctx));
    assert.notEqual(second.jobId, first.jobId);
    await harness.runtime.whenIdle();
    assert.equal(enrichment.calls.length, 2);
  });

  it('dryRun 与真实执行使用不同的请求指纹', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const request = createAgentIdempotencyRequest({ requestId: 'req-dry', dryRun: true });
    mustSucceed(await harness.surface.startEnrichment(client, request, harness.ctx));

    await assert.rejects(
      () =>
        harness.surface.startEnrichment(
          client,
          { ...request, dryRun: false },
          harness.ctx,
        ),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'conflict');
        return true;
      },
    );
  });

  it('startRequest 辅助构造的请求字段合法', () => {
    const request = startRequest({ requestId: 'req-helper' });
    assert.equal(request.strategy, 'fill_missing');
    assert.deepEqual(request.items, [{ libraryId: 1, itemKey: 'BIB00001' }]);
  });
});
