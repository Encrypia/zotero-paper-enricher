import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AppEvents } from '../../src/core/events.js';
import { createEventBus } from '../../src/core/events.js';
import { bindJobEvents, createJobProgressModel, reduceJobEvent, type JobProgressModel } from '../../src/ui/job-events.js';

describe('job:* 事件订阅', () => {
  it('只处理当前任务的进度事件', () => {
    let state = createJobProgressModel('job-1');
    state = reduceJobEvent(state, { type: 'job:started', payload: { jobId: 'other', total: 9 } });
    assert.equal(state.progress.total, 0);
    assert.equal(state.lastEvent, null);

    state = reduceJobEvent(state, { type: 'job:started', payload: { jobId: 'job-1', total: 4 } });
    assert.equal(state.progress.total, 4);
    assert.equal(state.status, 'running');

    state = reduceJobEvent(state, {
      type: 'job:progress',
      payload: {
        jobId: 'job-1',
        progress: { total: 4, completed: 2, succeeded: 1, failed: 1, skipped: 0, currentLabel: '题名' },
      },
    });
    assert.equal(state.progress.completed, 2);
    assert.equal(state.progress.currentLabel, '题名');

    state = reduceJobEvent(state, { type: 'job:finished', payload: { jobId: 'job-1', status: 'partial' } });
    assert.equal(state.status, 'partial');

    state = reduceJobEvent(state, { type: 'job:cancelled', payload: { jobId: 'job-1', reason: '用户取消' } });
    assert.equal(state.cancelled, true);
    assert.equal(state.status, 'cancelled');
  });

  it('绑定事件总线后可退订', () => {
    const bus = createEventBus<AppEvents>();
    const updates: JobProgressModel[] = [];
    const stop = bindJobEvents(bus, () => 'job-1', (state) => updates.push(state));

    bus.emit('job:started', { jobId: 'other', total: 10 });
    assert.equal(updates.length, 0);

    bus.emit('job:started', { jobId: 'job-1', total: 3 });
    bus.emit('job:progress', {
      jobId: 'job-1',
      progress: { total: 3, completed: 1, succeeded: 1, failed: 0, skipped: 0, currentLabel: 'A' },
    });
    bus.emit('job:finished', { jobId: 'job-1', status: 'success' });
    assert.equal(updates.length, 3);
    assert.equal(updates.at(-1)?.status, 'success');
    assert.equal(updates.at(-1)?.progress.completed, 1);

    stop();
    bus.emit('job:progress', {
      jobId: 'job-1',
      progress: { total: 3, completed: 3, succeeded: 3, failed: 0, skipped: 0, currentLabel: null },
    });
    assert.equal(updates.length, 3);
  });

  it('任务切换后忽略旧任务进度', () => {
    const bus = createEventBus<AppEvents>();
    let current: string | null = 'job-1';
    const updates: JobProgressModel[] = [];
    const stop = bindJobEvents(bus, () => current, (state) => updates.push(state));
    bus.emit('job:started', { jobId: 'job-1', total: 2 });
    current = 'job-2';
    bus.emit('job:progress', {
      jobId: 'job-1',
      progress: { total: 2, completed: 2, succeeded: 2, failed: 0, skipped: 0, currentLabel: null },
    });
    assert.equal(updates.length, 1);
    bus.emit('job:started', { jobId: 'job-2', total: 5 });
    assert.equal(updates.at(-1)?.jobId, 'job-2');
    assert.equal(updates.at(-1)?.progress.total, 5);
    stop();
  });
});
