import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  backoffDelay,
  createEventBus,
  createJobQueue,
  createLogger,
  createMemorySink,
  createModuleRegistry,
  createRateLimiter,
  createServiceContainer,
  DuplicateTaskError,
  ModuleLifecycleError,
  ModuleRegistrationError,
  ProviderFailureError,
  ServiceRegistrationError,
  TaskCancelledError,
  withRetry,
} from '../../src/core/index.js';
import { createNullLogger } from '../../src/contracts/logging.js';
import type { AppEvents } from '../../src/core/events.js';

/** 记录睡眠而不真正等待，便于断言退避与限速。 */
function fakeSleep(): { delays: number[]; sleep: (ms: number) => Promise<void> } {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms);
    },
  };
}

describe('重试', () => {
  it('5xx 按指数退避重试，最终成功返回结果', async () => {
    const { delays, sleep } = fakeSleep();
    let calls = 0;
    const value = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw Object.assign(new Error('bad gateway'), { status: 502 });
        return 'ok';
      },
      { attempts: 3, baseDelayMs: 100, signal: undefined, sleep },
    );
    assert.equal(value, 'ok');
    assert.equal(calls, 3);
    assert.deepEqual(delays, [100, 200]);
  });

  it('429 不重试，直接抛出契约错误', async () => {
    const { sleep } = fakeSleep();
    let calls = 0;
    await assert.rejects(
      withRetry(
        async () => {
          calls += 1;
          throw Object.assign(new Error('slow down'), { status: 429 });
        },
        { attempts: 3, baseDelayMs: 10, sleep },
      ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderFailureError);
        assert.equal(error.providerError.code, 'rate_limited');
        return true;
      },
    );
    assert.equal(calls, 1);
  });

  it('身份不匹配不重试', async () => {
    const { sleep } = fakeSleep();
    let calls = 0;
    await assert.rejects(
      withRetry(
        async () => {
          calls += 1;
          throw Object.assign(new Error('DOI 不匹配'), { identityMismatch: true });
        },
        { attempts: 3, baseDelayMs: 10, sleep },
      ),
      (error: unknown) => error instanceof ProviderFailureError,
    );
    assert.equal(calls, 1);
  });

  it('退避等待期间取消会立即结束', async () => {
    const controller = new AbortController();
    const delays: number[] = [];
    await assert.rejects(
      withRetry(
        async () => {
          throw Object.assign(new Error('timeout'), { status: 504 });
        },
        {
          attempts: 3,
          baseDelayMs: 1000,
          signal: controller.signal,
          sleep: async (ms, signal) => {
            delays.push(ms);
            controller.abort();
            if (signal?.aborted) throw new TaskCancelledError();
          },
        },
      ),
      TaskCancelledError,
    );
    assert.deepEqual(delays, [1000]);
  });

  it('退避延迟有上限', () => {
    assert.equal(backoffDelay(1, 100, 250), 100);
    assert.equal(backoffDelay(3, 100, 250), 250);
  });
});

describe('限速', () => {
  it('同一来源保持最小间隔，不同来源互不影响', () => {
    let now = 0;
    const limiter = createRateLimiter({ minIntervalMs: 1000, now: () => now });
    assert.equal(limiter.delayFor('crossref'), 0);
    limiter.record('crossref');
    now = 400;
    assert.equal(limiter.delayFor('crossref'), 600);
    assert.equal(limiter.delayFor('openalex'), 0);
    now = 1000;
    assert.equal(limiter.delayFor('crossref'), 0);
  });

  it('限流状态到期后自动解除', () => {
    let now = 0;
    const limiter = createRateLimiter({ minIntervalMs: 10, blockDurationMs: 5000, now: () => now });
    limiter.block('pubmed', 1000);
    assert.equal(limiter.isBlocked('pubmed'), true);
    now = 1001;
    assert.equal(limiter.isBlocked('pubmed'), false);
  });
});

describe('事件总线', () => {
  it('订阅者抛错不影响其他订阅者，取消订阅生效', () => {
    const errors: unknown[] = [];
    const bus = createEventBus<AppEvents>({ onHandlerError: (error) => errors.push(error) });
    const seen: string[] = [];
    const unsubscribe = bus.on('module:registered', () => {
      throw new Error('boom');
    });
    bus.on('module:registered', (payload) => seen.push(payload.moduleId));
    bus.emit('module:registered', { moduleId: 'abstract' });
    assert.deepEqual(seen, ['abstract']);
    assert.equal(errors.length, 1);
    unsubscribe();
    assert.equal(bus.listenerCount('module:registered'), 1);
  });
});

describe('日志脱敏', () => {
  it('敏感字段整值丢弃，消息中的密钥被替换', () => {
    const sink = createMemorySink();
    const logger = createLogger({ sink, scope: 'test', level: 'debug' });
    logger.info('调用失败 apiKey=sk-abcdef123456', {
      apiKey: 'sk-abcdef123456',
      authorization: 'Bearer abcdef123456',
      provider: 'crossref',
      nested: { token: 'token12345678', ok: 1 },
    });
    const entry = sink.entries[0];
    assert.ok(entry);
    assert.equal(entry.message.includes('sk-abcdef123456'), false);
    assert.equal(entry.fields.apiKey, '[REDACTED]');
    assert.equal(entry.fields.authorization, '[REDACTED]');
    assert.equal(entry.fields.provider, 'crossref');
    assert.deepEqual(entry.fields.nested, { token: '[REDACTED]', ok: 1 });
    assert.equal(JSON.stringify(sink.entries).includes('sk-abcdef123456'), false);
  });

  it('级别过滤与子作用域', () => {
    const sink = createMemorySink();
    const logger = createLogger({ sink, level: 'warn' });
    logger.debug('debug');
    logger.info('info');
    logger.warn('warn');
    logger.child('queue').error('error');
    assert.deepEqual(
      sink.entries.map((entry) => `${entry.scope}:${entry.level}`),
      ['core:warn', 'core.queue:error'],
    );
  });
});

describe('DI 容器', () => {
  it('拒绝未知服务名、重复注册与冻结后注册', () => {
    const container = createServiceContainer();
    assert.throws(() => container.get('abstract'), ServiceRegistrationError);
    assert.throws(
      () => container.register('nope' as never, {} as never),
      ServiceRegistrationError,
    );
    container.register('identity', {
      resolve: async () => ({ status: 'not_found' }) as never,
      resolveJournal: async () => ({ status: 'not_found' }) as never,
    });
    assert.throws(
      () => container.register('identity', {} as never),
      ServiceRegistrationError,
    );
    container.freeze();
    assert.throws(
      () => container.register('storage', {} as never),
      ServiceRegistrationError,
    );
  });

  it('missing 列出尚未注册的契约服务', () => {
    const container = createServiceContainer();
    assert.equal(container.missing().length > 0, true);
    assert.equal(container.names().length, 0);
  });
});

describe('模块生命周期', () => {
  const context = { services: createServiceContainer(), logger: createNullLogger() };

  it('按 provides/requires 排序并在停止时逆序', async () => {
    const registry = createModuleRegistry();
    const order: string[] = [];
    registry.register({
      id: 'storage',
      requires: [],
      provides: ['storage'],
      start: () => void order.push('storage.start'),
      stop: () => void order.push('storage.stop'),
    });
    context.services.register('storage', {} as never);
    registry.register({
      id: 'abstract',
      requires: ['storage'],
      provides: ['abstract'],
      start: () => void order.push('abstract.start'),
      stop: () => void order.push('abstract.stop'),
    });
    await registry.startAll(context);
    await registry.stopAll(context);
    assert.deepEqual(order, ['storage.start', 'abstract.start', 'abstract.stop', 'storage.stop']);
  });

  it('重复注册与循环依赖报错', () => {
    const registry = createModuleRegistry();
    registry.register({ id: 'a', requires: [], start: () => undefined, stop: () => undefined });
    assert.throws(
      () => registry.register({ id: 'a', requires: [], start: () => undefined, stop: () => undefined }),
      ModuleRegistrationError,
    );

    const cyclic = createModuleRegistry();
    cyclic.register({
      id: 'x',
      requires: ['notes'],
      provides: ['ai'],
      start: () => undefined,
      stop: () => undefined,
    });
    cyclic.register({
      id: 'y',
      requires: ['ai'],
      provides: ['notes'],
      start: () => undefined,
      stop: () => undefined,
    });
    assert.throws(() => cyclic.order(), ModuleLifecycleError);
  });

  it('缺少依赖服务时拒绝启动', async () => {
    const registry = createModuleRegistry();
    registry.register({ id: 'notes', requires: ['ai'], start: () => undefined, stop: () => undefined });
    await assert.rejects(registry.startAll(context), /缺少依赖服务/);
  });

  it('启动失败会回滚已启动模块', async () => {
    const registry = createModuleRegistry();
    const stopped: string[] = [];
    registry.register({
      id: 'ok',
      requires: [],
      start: () => undefined,
      stop: () => void stopped.push('ok'),
    });
    registry.register({
      id: 'broken',
      requires: [],
      start: () => {
        throw new Error('boom');
      },
      stop: () => void stopped.push('broken'),
    });
    await assert.rejects(registry.startAll(context), /broken 启动失败/);
    assert.deepEqual(stopped, ['ok']);
    assert.deepEqual(registry.state().started, []);
  });
});

describe('任务队列', () => {
  it('相同幂等键在未完成期间不得重复入队', async () => {
    const queue = createJobQueue({ logger: createNullLogger(), sleep: async () => undefined });
    let release: () => void = () => undefined;
    const first = queue.submit({
      idempotencyKey: 'doi:10.1/x#abstract',
      label: '论文 A',
      provider: null,
      run: () => new Promise<void>((resolve) => (release = resolve)),
    });
    await assert.rejects(
      queue.submit({ idempotencyKey: 'doi:10.1/x#abstract', label: '论文 A', provider: null, run: async () => undefined }),
      DuplicateTaskError,
    );
    release();
    await first;
    assert.equal(queue.stats().succeeded, 1);
  });

  it('429 来源在当前批次被跳过，后续任务不再请求', async () => {
    const events = createEventBus<AppEvents>();
    const skipped: string[] = [];
    events.on('provider:skipped', (payload) => skipped.push(payload.provider));
    let now = 0;
    const limiter = createRateLimiter({ minIntervalMs: 0, blockDurationMs: 10_000, now: () => now });
    const queue = createJobQueue({
      logger: createNullLogger(),
      rateLimiter: limiter,
      events,
      sleep: async () => undefined,
      retryBaseDelayMs: 1,
    });

    await assert.rejects(
      queue.submit({
        idempotencyKey: 'a',
        label: 'A',
        provider: 'crossref',
        run: async () => {
          throw Object.assign(new Error('too many'), { status: 429 });
        },
      }),
    );
    limiter.block('crossref', now + 5000);
    await assert.rejects(
      queue.submit({
        idempotencyKey: 'b',
        label: 'B',
        provider: 'crossref',
        run: async () => 'should not run',
      }),
      (error: unknown) => error instanceof ProviderFailureError && error.providerError.code === 'rate_limited',
    );
    assert.deepEqual(skipped, ['crossref']);
    const stats = queue.stats();
    assert.equal(stats.failed, 1);
    assert.equal(stats.skipped, 1);
  });

  it('取消排队中的任务，运行中的任务通过信号结束', async () => {
    const queue = createJobQueue({ logger: createNullLogger(), concurrency: 1, sleep: async () => undefined });
    let started = false;
    const running = queue.submit({
      idempotencyKey: 'run',
      label: '运行中',
      provider: null,
      run: (context) =>
        new Promise<void>((_resolve, reject) => {
          started = true;
          context.signal.addEventListener('abort', () => reject(new TaskCancelledError()), { once: true });
        }),
    });
    const queued = queue.submit({
      idempotencyKey: 'wait',
      label: '排队中',
      provider: null,
      run: async () => 'never',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(started, true);
    queue.cancel('wait');
    queue.cancel('run');
    await assert.rejects(queued, TaskCancelledError);
    await assert.rejects(running, TaskCancelledError);
    assert.equal(queue.stats().cancelled, 2);
  });

  it('进度事件按完成数递增', async () => {
    const events = createEventBus<AppEvents>();
    const progress: number[] = [];
    events.on('job:progress', (payload) => progress.push(payload.progress.completed));
    const queue = createJobQueue({ logger: createNullLogger(), events, sleep: async () => undefined });
    await queue.submit({ idempotencyKey: '1', label: '一', provider: null, run: async () => 1 });
    await queue.submit({ idempotencyKey: '2', label: '二', provider: null, run: async () => 2 });
    await queue.drain();
    assert.deepEqual(progress, [0, 1, 1, 2]);
  });
});

describe('任务队列的终态语义', () => {
  it('已完成任务的幂等键可以再次提交', async () => {
    const queue = createJobQueue({ logger: createNullLogger(), sleep: async () => undefined });
    const first = await queue.submit({
      idempotencyKey: 'same-key',
      label: '甲',
      provider: null,
      run: async () => 'first',
    });
    const second = await queue.submit({
      idempotencyKey: 'same-key',
      label: '甲',
      provider: null,
      run: async () => 'second',
    });
    assert.equal(first, 'first');
    assert.equal(second, 'second');
    assert.equal(queue.stats().succeeded, 2);
  });

  it('排队中的同键仍然拒绝重复入队', async () => {
    const queue = createJobQueue({ logger: createNullLogger(), sleep: async () => undefined });
    let release: () => void = () => undefined;
    const running = queue.submit({
      idempotencyKey: 'running-key',
      label: '运行中',
      provider: null,
      run: () => new Promise<void>((resolve) => (release = resolve)),
    });
    const queued = queue.submit({
      idempotencyKey: 'queued-key',
      label: '排队中',
      provider: null,
      run: async () => 'never',
    });
    await assert.rejects(
      queue.submit({
        idempotencyKey: 'queued-key',
        label: '重复',
        provider: null,
        run: async () => 'duplicate',
      }),
      DuplicateTaskError,
    );
    queue.cancel('queued-key');
    await assert.rejects(queued, TaskCancelledError);
    release();
    await running;
  });

  it('来源限流跳过时发 not_requested，而不是 failed', async () => {
    const events = createEventBus<AppEvents>();
    const finished: string[] = [];
    events.on('job:finished', (payload) => finished.push(payload.status));
    const limiter = createRateLimiter({ minIntervalMs: 0, now: () => 0 });
    const queue = createJobQueue({
      logger: createNullLogger(),
      rateLimiter: limiter,
      events,
      sleep: async () => undefined,
    });
    limiter.block('crossref', 5000);
    await assert.rejects(
      queue.submit({
        idempotencyKey: 'blocked',
        label: '被限流',
        provider: 'crossref',
        run: async () => 'never',
      }),
      ProviderFailureError,
    );
    assert.deepEqual(finished, ['not_requested']);
    assert.equal(queue.stats().skipped, 1);
    assert.equal(queue.stats().failed, 0);
  });
});

describe('模块生命周期相位', () => {
  const makeContext = (): { services: ReturnType<typeof createServiceContainer>; logger: ReturnType<typeof createNullLogger> } => ({
    services: createServiceContainer(),
    logger: createNullLogger(),
  });

  it('stopAll 后 stopped 是当前视图，phase 可查询，且可再次启动', async () => {
    const registry = createModuleRegistry();
    const starts: string[] = [];
    registry.register({
      id: 'alpha',
      requires: [],
      start: () => void starts.push('alpha'),
      stop: () => undefined,
    });
    const context = makeContext();

    assert.equal(registry.phase('alpha'), 'registered');
    assert.equal(registry.phase('missing'), null);

    await registry.startAll(context);
    assert.equal(registry.phase('alpha'), 'started');
    assert.deepEqual(registry.state().stopped, []);

    await registry.stopAll(context);
    assert.equal(registry.phase('alpha'), 'stopped');
    assert.deepEqual(registry.state().started, []);
    assert.deepEqual(registry.state().stopped, ['alpha']);

    await registry.startAll(context);
    assert.equal(registry.phase('alpha'), 'started');
    assert.deepEqual(registry.state().stopped, []);
    assert.deepEqual(starts, ['alpha', 'alpha']);
  });

  it('重复 startAll 不重复启动已在运行的模块', async () => {
    const registry = createModuleRegistry();
    let started = 0;
    registry.register({
      id: 'once',
      requires: [],
      start: () => void (started += 1),
      stop: () => undefined,
    });
    const context = makeContext();
    await registry.startAll(context);
    await registry.startAll(context);
    assert.equal(started, 1);
  });

  it('启动失败时失败模块记为 failed，已启动模块被停止', async () => {
    const registry = createModuleRegistry();
    const stopped: string[] = [];
    registry.register({
      id: 'ok',
      requires: [],
      start: () => undefined,
      stop: () => void stopped.push('ok'),
    });
    registry.register({
      id: 'broken',
      requires: [],
      start: () => {
        throw new Error('boom');
      },
      stop: () => void stopped.push('broken'),
    });
    await assert.rejects(registry.startAll(makeContext()), /broken 启动失败/);
    assert.equal(registry.phase('ok'), 'stopped');
    assert.equal(registry.phase('broken'), 'failed');
    assert.deepEqual(registry.state().started, []);
    assert.deepEqual(stopped, ['ok']);
  });
});
