import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { anySignal, createFallbackController, ensureAbortController } from '../../src/app/adapters/abort-polyfill.js';

/**
 * Zotero 的插件沙箱里没有 AbortController（实测报 "AbortController is not
 * defined"），而任务队列、取消与 13 的任务上下文都依赖它。
 * 这里直接验证兜底实现覆盖了项目用到的子集；不改全局，因为 Node 自带原生实现。
 */
describe('AbortController 兜底实现', () => {
  it('abort 后触发一次订阅回调，且 aborted 变 true', () => {
    const controller = createFallbackController();
    let fired = 0;
    controller.signal.addEventListener('abort', () => {
      fired += 1;
    });
    assert.equal(controller.signal.aborted, false);
    controller.abort();
    assert.equal(controller.signal.aborted, true);
    assert.equal(fired, 1);
    controller.abort();
    assert.equal(fired, 1, '重复 abort 不应再次触发');
  });

  it('取消后 throwIfAborted 抛错，未取消时不抛', () => {
    const controller = createFallbackController();
    assert.doesNotThrow(() => controller.signal.throwIfAborted());
    controller.abort();
    assert.throws(() => controller.signal.throwIfAborted());
  });

  it('removeEventListener 后不再收到回调', () => {
    const controller = createFallbackController();
    let fired = 0;
    const listener = (): void => {
      fired += 1;
    };
    controller.signal.addEventListener('abort', listener);
    controller.signal.removeEventListener('abort', listener);
    controller.abort();
    assert.equal(fired, 0);
  });

  it('anySignal：任一来源中断即中断', () => {
    const a = createFallbackController();
    const b = createFallbackController();
    const combined = anySignal([a.signal, b.signal]);
    assert.equal(combined.aborted, false);
    b.abort();
    assert.equal(combined.aborted, true);
  });

  it('anySignal：传入时已中断的来源立即生效', () => {
    const a = createFallbackController();
    a.abort();
    const combined = anySignal([a.signal]);
    assert.equal(combined.aborted, true);
  });

  it('原生存在时 ensureAbortController 不覆盖', () => {
    const before = globalThis.AbortController;
    ensureAbortController();
    assert.equal(globalThis.AbortController, before);
  });
});

