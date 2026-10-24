import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFakeEnrichment, createFakeLibrary, createHarness, libraryEntry, mustSucceed, waitFor } from './fakes.js';
import { bodyOf, createHttpHarness } from './transport-helpers.js';
import { startRequest } from './request-helpers.js';

interface ToolCallBody {
  result: {
    structuredContent: {
      status: string;
      value: {
        jobId?: string;
        items?: { auditId: string; operationId: string | null }[];
        [key: string]: unknown;
      };
      note: string | null;
    };
    isError: boolean;
  };
}

describe('HTTP 与 MCP 调用产生一致的任务与审计关联', () => {
  it('同一 jobId 在直接调用与 HTTP 调用中指向同一份记录', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client, token } = await harness.pair();
    const http = createHttpHarness(harness);

    const init = await http.post(token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    const sessionId = init.headers['mcp-session-id'] ?? '';
    assert.ok(sessionId);

    const started = await http.post(
      token,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'start_enrichment',
          arguments: startRequest({ requestId: 'req-http-1' }),
        },
      },
      { 'mcp-session-id': sessionId },
    );
    assert.equal(started.status, 200);
    const startedBody = bodyOf(started) as unknown as ToolCallBody;
    assert.equal(startedBody.result.isError, false);
    const jobId = startedBody.result.structuredContent.value.jobId;
    assert.ok(jobId);

    await harness.runtime.whenIdle();

    const view = mustSucceed(await harness.surface.getJob(client, jobId, harness.ctx));
    assert.equal(view.jobId, jobId);
    assert.equal(view.status, 'success');
    assert.equal(view.items.length, 1);

    const activityQuery = {
      clientId: null,
      jobId,
      operationId: null,
      item: null,
      since: null,
      until: null,
      kinds: ['request_accepted', 'provider_attempt', 'item_changed', 'job_finished'] as const,
      cursor: null,
      limit: 50,
    };
    const direct = mustSucceed(
      await harness.surface.queryActivity(
        client,
        { ...activityQuery, kinds: [...activityQuery.kinds] },
        harness.ctx,
      ),
    );
    const viaHttp = await http.post(
      token,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'query_activity',
          arguments: { jobId, kinds: [...activityQuery.kinds], limit: 50 },
        },
      },
      { 'mcp-session-id': sessionId },
    );
    const httpBody = bodyOf(viaHttp) as unknown as ToolCallBody;
    const httpItems = httpBody.result.structuredContent.value.items ?? [];
    assert.deepEqual(
      httpItems.map((event) => event.auditId),
      direct.items.map((event) => event.auditId),
    );
    assert.ok(direct.items.every((event) => event.auditId.length > 0));

    const changes = mustSucceed(
      await harness.surface.getChanges(
        client,
        {
          clientId: null,
          jobId,
          operationId: null,
          item: null,
          since: null,
          until: null,
          kinds: ['item_changed'],
          cursor: null,
          limit: 10,
        },
        harness.ctx,
      ),
    );
    assert.equal(changes.items.length, 1);
    const operationId = changes.items[0]?.operationId;
    assert.ok(operationId);
    const linked = direct.items.filter((event) => event.operationId === operationId);
    assert.equal(linked.length, 1, '操作编号必须能串起审计事件与变更记录');
  });

  it('前端反复轮询不会取消任务（断连不等于取消）', async () => {
    const enrichment = createFakeEnrichment({ behavior: () => 'hang' });
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment,
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-disconnect' }),
        harness.ctx,
      ),
    );
    await waitFor(() => enrichment.calls.length === 1);

    for (let index = 0; index < 3; index += 1) {
      const view = mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
      assert.equal(view.status, 'running');
    }
    assert.equal(enrichment.calls.length, 1, '轮询不得重新执行');

    mustSucceed(await harness.surface.cancelJob(client, accepted.jobId, harness.ctx));
    await harness.runtime.whenIdle();
  });

  it('超时失败保留来源错误，不改写为"写入成功"', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment({ behavior: () => 'fail_retryable' }),
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-timeout' }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();

    const view = mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
    assert.equal(view.status, 'failed');
    assert.equal(view.items[0]?.status, 'failed');
    assert.equal(view.items[0]?.errors[0]?.code, 'server_error');
    assert.equal((harness.activity as unknown as { operations: unknown[] }).operations.length, 0);
  });
});
