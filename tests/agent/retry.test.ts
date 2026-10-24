import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AgentRequestError } from '../../src/agent/errors.js';
import { createFakeEnrichment, createFakeLibrary, createHarness, libraryEntry, mustSucceed } from './fakes.js';
import { startRequest } from './request-helpers.js';

describe('失败与重试', () => {
  it('仅重试可重试的失败项，并产生新任务', async () => {
    const enrichment = createFakeEnrichment({
      behavior: (itemKey) => (itemKey === 'BIB00001' ? 'fail_retryable' : 'fail_permanent'),
    });
    const harness = await createHarness({
      library: createFakeLibrary({
        entries: [libraryEntry({ itemKey: 'BIB00001' }), libraryEntry({ itemKey: 'BIB00002' })],
      }),
      enrichment,
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({
          requestId: 'req-retry-1',
          items: [
            { libraryId: 1, itemKey: 'BIB00001' },
            { libraryId: 1, itemKey: 'BIB00002' },
          ],
        }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();

    const failedView = mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
    assert.equal(failedView.status, 'failed');
    assert.equal(failedView.retryableFailedCount, 1, '身份不匹配的失败不可重试');

    enrichment.behavior = () => 'success';
    const retry = mustSucceed(await harness.surface.retryFailed(client, accepted.jobId, harness.ctx));
    assert.notEqual(retry.jobId, accepted.jobId);
    assert.equal(retry.itemCount, 1);
    await harness.runtime.whenIdle();

    const retried = mustSucceed(await harness.surface.getJob(client, retry.jobId, harness.ctx));
    assert.equal(retried.status, 'success');
    assert.equal(enrichment.calls.length, 3);
  });

  it('没有可重试项时返回 not_found 并说明不可重试原因', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment({ behavior: () => 'fail_permanent' }),
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(client, startRequest({ requestId: 'req-retry-2' }), harness.ctx),
    );
    await harness.runtime.whenIdle();

    const retry = await harness.surface.retryFailed(client, accepted.jobId, harness.ctx);
    assert.equal(retry.status, 'not_found');
    assert.match(retry.note ?? '', /不可重试/);
  });

  it('任务未结束时重试报 conflict', async () => {
    const enrichment = createFakeEnrichment({ behavior: () => 'hang' });
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment,
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(client, startRequest({ requestId: 'req-retry-3' }), harness.ctx),
    );
    await assert.rejects(
      () => harness.surface.retryFailed(client, accepted.jobId, harness.ctx),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'conflict');
        return true;
      },
    );
    mustSucceed(await harness.surface.cancelJob(client, accepted.jobId, harness.ctx));
    await harness.runtime.whenIdle();
  });

  it('重复调用重试返回同一重试任务，不重复执行', async () => {
    const enrichment = createFakeEnrichment({ behavior: () => 'fail_retryable' });
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment,
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(client, startRequest({ requestId: 'req-retry-4' }), harness.ctx),
    );
    await harness.runtime.whenIdle();
    const first = mustSucceed(await harness.surface.retryFailed(client, accepted.jobId, harness.ctx));
    const second = mustSucceed(await harness.surface.retryFailed(client, accepted.jobId, harness.ctx));
    assert.equal(second.jobId, first.jobId);
    await harness.runtime.whenIdle();
    assert.equal(enrichment.calls.length, 2);
  });

  it('查询任务不会把失败自动变成成功或触发重试', async () => {
    const enrichment = createFakeEnrichment({ behavior: () => 'fail_retryable' });
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment,
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(client, startRequest({ requestId: 'req-retry-5' }), harness.ctx),
    );
    await harness.runtime.whenIdle();
    const first = mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
    const second = mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
    assert.equal(first.status, 'failed');
    assert.equal(second.status, 'failed');
    assert.equal(enrichment.calls.length, 1);
    assert.equal(first.items[0]?.errors[0]?.code, 'server_error');
    assert.equal(first.items[0]?.errors[0]?.retryable, true);
  });
});
