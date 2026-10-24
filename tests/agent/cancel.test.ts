import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AgentRequestError } from '../../src/agent/errors.js';
import {
  createFakeEnrichment,
  createFakeLibrary,
  createHarness,
  jobItem,
  libraryEntry,
  mustSucceed,
  waitFor,
} from './fakes.js';
import { startRequest } from './request-helpers.js';

describe('任务取消', () => {
  it('取消进行中的任务：标记 cancelled 与 user_cancelled，不声称已回滚', async () => {
    const enrichment = createFakeEnrichment({ behavior: () => 'hang' });
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment,
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(client, startRequest({ requestId: 'req-cancel-1' }), harness.ctx),
    );
    await waitFor(() => enrichment.calls.length === 1);

    const running = mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
    assert.equal(running.status, 'running');

    const cancelledView = mustSucceed(await harness.surface.cancelJob(client, accepted.jobId, harness.ctx));
    assert.equal(cancelledView.status, 'cancelled');
    assert.equal(cancelledView.interruption?.reason, 'user_cancelled');
    await harness.runtime.whenIdle();

    const after = mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
    assert.equal(after.status, 'cancelled');
    assert.equal(jobItem(await harness.jobs.get(accepted.jobId) ?? failJob(), 'BIB00001').status, 'cancelled');
  });

  it('取消已结束的任务不改变状态并说明原因', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(client, startRequest({ requestId: 'req-cancel-2' }), harness.ctx),
    );
    await harness.runtime.whenIdle();

    const result = await harness.surface.cancelJob(client, accepted.jobId, harness.ctx);
    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /已结束/);
    assert.equal(result.value?.status, 'success');
  });

  it('取消他人或不存在的任务返回 not_found', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const owner = await harness.pair('任务所有者');
    const other = await harness.pair('其他客户端');
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(owner.client, startRequest({ requestId: 'req-own' }), harness.ctx),
    );
    await harness.runtime.whenIdle();

    await assert.rejects(
      () => harness.surface.cancelJob(other.client, accepted.jobId, harness.ctx),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'not_found');
        return true;
      },
    );
    await assert.rejects(
      () => harness.surface.getJob(other.client, accepted.jobId, harness.ctx),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'not_found');
        return true;
      },
    );
  });

  it('取消后逐项结果为 cancelled，任务不会变成 failed', async () => {
    const enrichment = createFakeEnrichment({ behavior: () => 'hang' });
    const harness = await createHarness({
      library: createFakeLibrary({
        entries: [
          libraryEntry({ itemKey: 'BIB00001' }),
          libraryEntry({ itemKey: 'BIB00002' }),
        ],
      }),
      enrichment,
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({
          requestId: 'req-cancel-3',
          items: [
            { libraryId: 1, itemKey: 'BIB00001' },
            { libraryId: 1, itemKey: 'BIB00002' },
          ],
        }),
        harness.ctx,
      ),
    );
    await waitFor(() => enrichment.calls.length === 1);
    mustSucceed(await harness.surface.cancelJob(client, accepted.jobId, harness.ctx));
    await harness.runtime.whenIdle();

    const view = mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
    assert.equal(view.status, 'cancelled');
    for (const item of view.items) assert.notEqual(item.status, 'failed');
  });
});

function failJob(): never {
  throw new Error('任务记录不存在');
}
