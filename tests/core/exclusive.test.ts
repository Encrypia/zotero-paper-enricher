import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createExclusiveTask, ExclusiveBusyError } from '../../src/core/exclusive.js';

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('单飞任务', () => {
  it('share：并发调用共享同一个执行结果', async () => {
    const task = createExclusiveTask<number>({ mode: 'share' });
    const gate = deferred<void>();
    let calls = 0;
    const first = task.run(async () => {
      calls += 1;
      await gate.promise;
      return 7;
    });
    const second = task.run(async () => {
      calls += 1;
      return 9;
    });
    assert.equal(task.busy(), true);
    gate.resolve();
    assert.equal(await first, 7);
    assert.equal(await second, 7, '并发调用拿到同一结果，不重复执行');
    assert.equal(calls, 1);
    assert.equal(task.busy(), false);
    assert.equal(await task.run(async () => 11), 11);
  });

  it('reject：并发调用立即失败，可用自定义错误', async () => {
    const gate = deferred<void>();
    const task = createExclusiveTask<number>({ mode: 'reject' });
    const first = task.run(async () => {
      await gate.promise;
      return 1;
    });
    await assert.rejects(task.run(async () => 2), ExclusiveBusyError);

    const custom = createExclusiveTask<number>({ mode: 'reject', busy: () => new Error('正在同步') });
    const running = custom.run(async () => {
      await gate.promise;
      return 1;
    });
    await assert.rejects(custom.run(async () => 2), /正在同步/);

    gate.resolve();
    assert.equal(await first, 1);
    assert.equal(await running, 1);
  });

  it('coalesce：并发调用立即返回占位值并通知调用方，可安排补跑', async () => {
    const settled: string[] = [];
    let coalesced = false;
    const task = createExclusiveTask<number>({
      mode: 'coalesce',
      onCoalesce: () => {
        coalesced = true;
      },
      onSettled: () => settled.push('settled'),
    });
    const gate = deferred<void>();
    const first = task.run(async () => {
      await gate.promise;
      return 1;
    }, () => 0);
    const placeholder = await task.run(async () => 2, () => 0);
    assert.equal(placeholder, 0, '被合并的调用立即返回，不等待');
    assert.equal(coalesced, true);

    gate.resolve();
    assert.equal(await first, 1);
    assert.deepEqual(settled, ['settled']);
    assert.equal(task.busy(), false);
    assert.equal(await task.run(async () => 3, () => 0), 3);
  });

  it('执行失败也会释放繁忙状态并触发 onSettled', async () => {
    let settled = 0;
    const task = createExclusiveTask<number>({ mode: 'share', onSettled: () => (settled += 1) });
    await assert.rejects(
      task.run(async () => {
        throw new Error('boom');
      }),
      /boom/,
    );
    assert.equal(task.busy(), false);
    assert.equal(settled, 1);
    assert.equal(await task.run(async () => 5), 5);
    assert.equal(settled, 2);
  });

  it('idle 等待进行中的执行结束（失败也算结束）', async () => {
    const task = createExclusiveTask<number>({ mode: 'share' });
    const gate = deferred<void>();
    const running = task.run(async () => {
      await gate.promise;
      throw new Error('boom');
    });
    let idleDone = false;
    const idle = task.idle().then(() => {
      idleDone = true;
    });
    await Promise.resolve();
    assert.equal(idleDone, false);

    gate.resolve();
    await running.catch(() => undefined);
    await idle;
    assert.equal(idleDone, true);
  });

  it('coalesce 缺少占位值时是编程错误', async () => {
    const task = createExclusiveTask<number>({ mode: 'coalesce' });
    const gate = deferred<void>();
    const first = task.run(async () => {
      await gate.promise;
      return 1;
    });
    assert.throws(() => task.run(async () => 2), /coalescedValue/);
    gate.resolve();
    assert.equal(await first, 1);
  });
});
