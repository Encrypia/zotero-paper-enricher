import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AgentRequestError } from '../../src/agent/errors.js';
import {
  createFakeEnrichment,
  createFakeLibrary,
  createHarness,
  createMemoryActivityStore,
  jobItem,
  libraryEntry,
  mustSucceed,
  waitFor,
} from './fakes.js';
import { startRequest } from './request-helpers.js';

describe('审计：与用户共用记录，且区分"受理"与"写入成功"', () => {
  it('一次补缺产生受理、来源尝试、字段写入与任务结束事件', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-audit-1' }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();

    const store = harness.activity as unknown as {
      events: {
        kind: string;
        jobId: string | null;
        clientId: string | null;
        requestId: string | null;
        operationId: string | null;
        actor: string;
        instanceId: string;
        summary: string;
        details: Record<string, unknown> | null;
      }[];
      operations: { operationId: string; jobId: string | null; actor: string; clientId: string | null }[];
    };
    const kinds = store.events.map((event) => event.kind);
    assert.ok(kinds.includes('request_accepted'));
    assert.ok(kinds.includes('provider_attempt'));
    assert.ok(kinds.includes('item_changed'));
    assert.ok(kinds.includes('job_finished'));

    const acceptedEvent = store.events.find(
      (event) => event.kind === 'request_accepted' && event.details?.tool === 'start_enrichment',
    );
    assert.ok(acceptedEvent);
    assert.equal(acceptedEvent.jobId, accepted.jobId);
    assert.equal(acceptedEvent.clientId, client.clientId);
    assert.equal(acceptedEvent.actor, 'agent');
    assert.equal(acceptedEvent.instanceId, 'instance-test-1');
    assert.match(acceptedEvent.summary, /尚未写入/);

    const changed = store.events.find((event) => event.kind === 'item_changed');
    assert.ok(changed);
    assert.ok(changed.operationId);
    const operation = store.operations.find((entry) => entry.operationId === changed.operationId);
    assert.ok(operation);
    assert.equal(operation.jobId, accepted.jobId);
    assert.equal(operation.actor, 'agent');
    assert.equal(operation.clientId, client.clientId);
  });

  it('受理后未完成时不写"字段已写入"', async () => {
    const enrichment = createFakeEnrichment({ behavior: () => 'hang' });
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment,
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-audit-2' }),
        harness.ctx,
      ),
    );
    await waitFor(() => enrichment.calls.length === 1);

    const events = (harness.activity as unknown as { events: { kind: string }[] }).events;
    assert.equal(events.filter((event) => event.kind === 'item_changed').length, 0);
    assert.equal(events.filter((event) => event.kind === 'request_accepted').length, 1);

    mustSucceed(await harness.surface.cancelJob(client, accepted.jobId, harness.ctx));
    await harness.runtime.whenIdle();
    const afterCancel = (harness.activity as unknown as { events: { kind: string }[] }).events;
    assert.equal(afterCancel.filter((event) => event.kind === 'item_changed').length, 0);
    assert.ok(afterCancel.some((event) => event.kind === 'job_finished'));
  });

  it('审计不可写时阻止新的写入任务，且不创建任务记录', async () => {
    const activity = createMemoryActivityStore();
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
      activity,
    });
    const { client } = await harness.pair();
    activity.failEventWrites = 1;

    await assert.rejects(
      () =>
        harness.surface.startEnrichment(
          client,
          startRequest({ requestId: 'req-audit-block' }),
          harness.ctx,
        ),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'internal');
        assert.equal(error.agentError.details?.audit, 'unavailable');
        assert.equal(error.agentError.details?.canContinueWithUserApproval, true);
        return true;
      },
    );
    assert.deepEqual(await harness.jobs.list(), [], '审计失败时不得留下任务记录');
  });

  it('用户显式允许跳过审计后继续，并把结果标为待核查', async () => {
    const activity = createMemoryActivityStore();
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
      activity,
      auditOnFailure: 'report_and_continue',
    });
    const { client } = await harness.pair();
    activity.failEventWrites = 10;

    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-audit-skip' }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();

    const record = await harness.jobs.get(accepted.jobId);
    assert.ok(record);
    assert.equal(record.auditDegraded, true);
    const item = jobItem(record, 'BIB00001');
    assert.equal(item.status, 'partial');
    assert.match(item.note ?? '', /待核查/);
  });

  it('变更记录写失败时条目为 partial，且不报告为可安全重试', async () => {
    const activity = createMemoryActivityStore();
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
      activity,
      auditOnFailure: 'report_and_continue',
    });
    const { client } = await harness.pair();
    activity.failOperationWrites = 1;

    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-audit-op' }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();

    const record = await harness.jobs.get(accepted.jobId);
    assert.ok(record);
    const item = jobItem(record, 'BIB00001');
    assert.equal(item.status, 'partial');
    assert.match(item.note ?? '', /待核查/);
    assert.equal(activity.operations.length, 0);
    assert.equal(
      (harness.activity as unknown as { events: { kind: string }[] }).events.filter(
        (event) => event.kind === 'item_changed',
      ).length,
      0,
    );
  });

  it('没有写入时只记录 item_skipped，不写 item_changed', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment({ behavior: () => 'no_write' }),
    });
    const { client } = await harness.pair();
    mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-audit-skip2' }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();
    const kinds = (harness.activity as unknown as { events: { kind: string }[] }).events.map(
      (event) => event.kind,
    );
    assert.ok(kinds.includes('item_skipped'));
    assert.ok(!kinds.includes('item_changed'));
    assert.equal((harness.activity as unknown as { operations: unknown[] }).operations.length, 0);
  });

  it('按客户端查询时不能读取其他客户端的记录', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const owner = await harness.pair('记录所有者');
    const other = await harness.pair('旁观者');
    mustSucceed(
      await harness.surface.startEnrichment(
        owner.client,
        startRequest({ requestId: 'req-view' }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();

    await assert.rejects(
      () =>
        harness.surface.queryActivity(
          other.client,
          {
            clientId: owner.client.clientId,
            jobId: null,
            operationId: null,
            item: null,
            since: null,
            until: null,
            kinds: ['request_accepted'],
            cursor: null,
            limit: 10,
          },
          harness.ctx,
        ),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'unauthorized');
        return true;
      },
    );
  });

  it('十个工具调用都会留下审计事件（含工具名）', async () => {
    let firstCall = true;
    const enrichment = createFakeEnrichment({
      behavior: () => {
        if (firstCall) {
          firstCall = false;
          return 'fail_retryable';
        }
        return 'success';
      },
    });
    const harness = await createHarness({
      library: createFakeLibrary({
        entries: [libraryEntry({ itemKey: 'BIB00001' })],
      }),
      enrichment,
    });
    const { client } = await harness.pair();

    const capabilities = await harness.surface.capabilities(client, harness.ctx);
    assert.ok(capabilities.ready);
    mustSucceed(await harness.surface.getSelection(client, null, harness.ctx));
    mustSucceed(
      await harness.surface.searchItems(
        client,
        { text: null, collection: null, missingField: null, limit: 5 },
        harness.ctx,
      ),
    );
    mustSucceed(await harness.surface.getItems(client, [{ libraryId: 1, itemKey: 'BIB00001' }], harness.ctx));
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-all-tools' }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();
    mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
    const cancelled = await harness.surface.cancelJob(client, accepted.jobId, harness.ctx);
    assert.equal(cancelled.status, 'partial');
    const retried = mustSucceed(
      await harness.surface.retryFailed(client, accepted.jobId, harness.ctx),
    );
    await harness.runtime.whenIdle();
    mustSucceed(
      await harness.surface.queryActivity(
        client,
        {
          clientId: null,
          jobId: null,
          operationId: null,
          item: null,
          since: null,
          until: null,
          kinds: ['request_accepted'],
          cursor: null,
          limit: 20,
        },
        harness.ctx,
      ),
    );
    mustSucceed(
      await harness.surface.getChanges(
        client,
        {
          clientId: null,
          jobId: retried.jobId,
          operationId: null,
          item: null,
          since: null,
          until: null,
          kinds: ['item_changed'],
          cursor: null,
          limit: 20,
        },
        harness.ctx,
      ),
    );

    const tools = new Set(
      (harness.activity as unknown as { events: { details: { tool?: string } | null }[] }).events
        .map((event) => event.details?.tool)
        .filter((tool): tool is string => typeof tool === 'string'),
    );
    for (const name of [
      'get_capabilities',
      'get_selection',
      'search_items',
      'get_items',
      'start_enrichment',
      'get_job',
      'cancel_job',
      'retry_failed',
      'query_activity',
      'get_changes',
    ]) {
      assert.ok(tools.has(name), `${name} 调用没有审计记录`);
    }
  });
});
