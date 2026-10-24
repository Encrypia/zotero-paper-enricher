import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { interruptedByRestart } from '../../src/contracts/jobs.js';
import { recoverInterruptedJobs } from '../../src/agent/jobs.js';
import { createNullLogger, createFakeEnrichment, createFakeLibrary, createHarness, jobRecord, libraryEntry, mustSucceed } from './fakes.js';
import { startRequest } from './request-helpers.js';
import { createMemoryActivityStore } from './fakes.js';

describe('进程重启与中断', () => {
  it('未结束任务标记 cancelled + process_restart，不标 failed、不自动续跑', async () => {
    const running = jobRecord({
      jobId: 'job-running',
      status: 'running',
      items: [
        { item: { libraryId: 1, itemKey: 'BIB00001' }, status: 'success', provider: 'crossref', errors: [], note: null },
        { item: { libraryId: 1, itemKey: 'BIB00002' }, status: 'not_requested', provider: null, errors: [], note: null },
      ],
      progress: { total: 2, completed: 1, succeeded: 1, failed: 0, skipped: 0, currentLabel: null },
    });
    const finished = jobRecord({ jobId: 'job-finished', status: 'success', finishedAt: '2026-01-02T04:00:00.000Z' });
    const harness = await createHarness({ jobs: undefined });
    await harness.jobs.save(running);
    await harness.jobs.save(finished);

    const recovered = await harness.runtime.recoverInterruptedJobs('2026-01-03T00:00:00.000Z');
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0]?.jobId, 'job-running');
    assert.equal(recovered[0]?.status, 'cancelled');
    assert.equal(recovered[0]?.interruption?.reason, 'process_restart');
    assert.equal(recovered[0]?.finishedAt, '2026-01-03T00:00:00.000Z');
    assert.deepEqual(
      recovered[0]?.items.map((item) => item.status),
      ['success', 'cancelled'],
    );

    const storedFinished = await harness.jobs.get('job-finished');
    assert.equal(storedFinished?.status, 'success');
    assert.equal(storedFinished?.interruption, null);
  });

  it('interruptedByRestart 记录已完成数量，恢复逻辑透传', async () => {
    assert.deepEqual(interruptedByRestart(3, '2026-01-02T03:04:05.000Z'), {
      reason: 'process_restart',
      at: '2026-01-02T03:04:05.000Z',
      completedCount: 3,
    });

    const store = createMemoryJobStoreWith([
      jobRecord({
        jobId: 'job-running-2',
        status: 'running',
        progress: { total: 5, completed: 3, succeeded: 2, failed: 1, skipped: 0, currentLabel: null },
      }),
    ]);
    const recovered = await recoverInterruptedJobs(store, '2026-01-05T00:00:00.000Z', createNullLogger());
    assert.equal(recovered[0]?.status, 'cancelled');
    assert.equal(recovered[0]?.interruption?.reason, 'process_restart');
  });

  it('恢复后查询任务可见中断原因，且不会重新入队', async () => {
    const enrichment = createFakeEnrichment();
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment,
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(client, startRequest({ requestId: 'req-restart' }), harness.ctx),
    );
    await harness.runtime.whenIdle();

    // 人为把任务改回 running，模拟"上次进程在任务未结束时退出"。
    const record = await harness.jobs.get(accepted.jobId);
    assert.ok(record);
    await harness.jobs.save({
      ...record,
      status: 'running',
      finishedAt: null,
      items: record.items.map((item) => ({ ...item, status: 'not_requested' })),
    });

    const recovered = await harness.runtime.recoverInterruptedJobs();
    assert.equal(recovered.length, 1);
    const view = mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
    assert.equal(view.status, 'cancelled');
    assert.equal(view.interruption?.reason, 'process_restart');
    assert.equal(enrichment.calls.length, 1, '恢复不得自动续跑');
  });

  it('本进程内任务不会被恢复逻辑误判', async () => {
    const harness = await createHarness({ activity: createMemoryActivityStore() });
    const recovered = await harness.runtime.recoverInterruptedJobs();
    assert.equal(recovered.length, 0);
  });
});

function createMemoryJobStoreWith(records: ReturnType<typeof jobRecord>[]) {
  const map = new Map(records.map((record) => [record.jobId, record]));
  return {
    async save(record: ReturnType<typeof jobRecord>) {
      map.set(record.jobId, record);
    },
    async get(jobId: string) {
      return map.get(jobId) ?? null;
    },
    async findByKey(key: string) {
      for (const record of map.values()) if (record.idempotencyKey === key) return record;
      return null;
    },
    async list() {
      return [...map.values()];
    },
  };
}
