import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canFill,
  canRetry,
  canScan,
  capabilities,
  createScanState,
  reduceScan,
  statusLine,
} from '../../src/ui/scan-state.js';
import { createFieldSelection, createScopeSelection } from '../../src/ui/types.js';
import type { ScanWindowState } from '../../src/ui/scan-state.js';

function baseState(patch: Partial<ScanWindowState> = {}) {
  return createScanState({
    scope: createScopeSelection({
      mode: 'selected_items',
      items: [
        { libraryId: 1, itemKey: 'ITEM0001' },
        { libraryId: 1, itemKey: 'ITEM0002' },
      ],
    }),
    fields: createFieldSelection(),
    ...patch,
  });
}

describe('补全窗口状态机守卫', () => {
  it('重复派发相同选项不作废预览或追加警告', () => {
    const paused = baseState({ phase: 'paused', pauseReason: 'awaiting_confirmation' });
    assert.equal(reduceScan(paused, { type: 'field_toggled', field: 'abstract', enabled: true }), paused);
    assert.equal(reduceScan(paused, { type: 'options_reset', fields: paused.fields }), paused);
  });
  it('引文来源暂停是 paused + 原因，不改写已完成/已取消，也不在运行中生效', () => {
    const completed = baseState({ phase: 'completed' });
    const paused = reduceScan(completed, { type: 'citation_sources_paused', message: '来源均被限流' });
    assert.equal(paused.phase, 'paused');
    assert.equal(paused.pauseReason, 'rate_limited');
    assert.equal(capabilities(paused).canResume, true);

    const running = baseState({ phase: 'running' });
    assert.equal(reduceScan(running, { type: 'citation_sources_paused', message: 'x' }), running);
  });

  it('取消扫描是终态 cancelled，不回 idle', () => {
    const scanning = reduceScan(baseState(), { type: 'scan_started', label: '扫描' });
    assert.equal(scanning.phase, 'scanning');
    const cancelled = reduceScan(scanning, { type: 'scan_cancelled' });
    assert.equal(cancelled.phase, 'cancelled');
    assert.equal(capabilities(cancelled).busy, false);
    // 取消后仍可再次补全。
    assert.equal(canScan(cancelled), true);
  });

  it('参考排序不得在运行中插入，也不会留下 scanning 相位', () => {
    const running = baseState({ phase: 'running' });
    assert.equal(
      reduceScan(running, { type: 'reference_sort_started', key: 'ITEM0001', label: '题名' }),
      running,
    );

    const started = reduceScan(baseState(), {
      type: 'reference_sort_started',
      key: 'ITEM0001',
      label: '题名',
    });
    assert.equal(started.phase, 'scanning');
    const finished = reduceScan(started, {
      type: 'reference_sort_finished',
      phase: 'paused',
      pauseReason: 'awaiting_confirmation',
      progress: started.progress,
    });
    assert.equal(finished.phase, 'paused');
    assert.equal(finished.pauseReason, 'awaiting_confirmation');
    // 从非 scanning 相位再收到 finished 时忽略，避免覆盖当前相位。
    assert.equal(
      reduceScan(finished, {
        type: 'reference_sort_finished',
        phase: 'idle',
        pauseReason: null,
        progress: finished.progress,
      }),
      finished,
    );
  });

  it('忙碌相位拒绝修改选项与进度之外的动作', () => {
    const running = baseState({ phase: 'running' });
    assert.equal(reduceScan(running, { type: 'field_toggled', field: 'abstract', enabled: false }), running);
    assert.equal(reduceScan(running, { type: 'scope_changed', scope: running.scope }), running);
    assert.equal(reduceScan(running, { type: 'scan_progress', progress: { completed: 1 } }), running);
  });
});

describe('补全窗口 capabilities', () => {
  it('空闲且范围/字段有效时可扫描、可补全，不可取消', () => {
    const state = baseState();
    const caps = capabilities(state);
    assert.equal(caps.busy, false);
    assert.equal(caps.canScan, true);
    assert.equal(caps.canFill, true);
    assert.equal(caps.canCancel, false);
    assert.equal(caps.canResume, false);
    assert.equal(caps.blockedReason, null);
    assert.equal(canFill(state), true);
  });

  it('扫描中为忙碌：可取消、不可改选项；停止中不可再取消', () => {
    const scanning = reduceScan(baseState(), { type: 'scan_started', label: '扫描' });
    assert.deepEqual(
      (({ busy, canCancel }) => ({ busy, canCancel }))(capabilities(scanning)),
      { busy: true, canCancel: true },
    );
    assert.equal(capabilities(scanning).canFill, false);

    const stopping = reduceScan(scanning, { type: 'cancelling' });
    assert.equal(capabilities(stopping).busy, true);
    assert.equal(capabilities(stopping).canCancel, false);
    assert.match(capabilities(stopping).blockedReason ?? '', /先停止当前任务/);
  });

  it('没有可重试项时不给重试入口，引文待续也算待处理', () => {
    const failed = baseState({ phase: 'failed' });
    assert.equal(canRetry(failed), false);

    const withPendingCitations = baseState({
      phase: 'paused',
      summary: {
        total: 2,
        written: 2,
        skipped: 0,
        failed: 0,
        invalidDoi: 0,
        cancelledCount: 0,
        pending: 0,
        citationsPending: 1,
        items: [],
      },
    });
    assert.equal(canRetry(withPendingCitations), true);
  });

  it('范围无效时给出可读原因', () => {
    const state = createScanState({ scope: createScopeSelection({ mode: 'selected_items', items: [] }) });
    const caps = capabilities(state);
    assert.equal(caps.canScan, false);
    assert.ok((caps.blockedReason ?? '').length > 0);
  });
});

describe('补全窗口状态行', () => {
  it('idle 不再谎报“正在读取本地状态”，暂停显示原因', () => {
    assert.equal(statusLine(baseState()), '');
    const paused = reduceScan(baseState({ phase: 'completed' }), {
      type: 'citation_sources_paused',
      message: '所有可用引文接口本次已停用',
    });
    assert.match(statusLine(paused), /引文接口/);
  });
});
