import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canResumeFrom,
  createLifecycleSnapshot,
  createMachineSnapshot,
  deriveOutcome,
  isActivePhase,
  isStopReason,
  isTerminalPhase,
  LIFECYCLE_PHASES,
  phaseForOutcome,
  STOP_REASONS,
  summarizeOutcomes,
} from '../../src/contracts/state.js';
import { OUTCOME_STATUSES } from '../../src/contracts/status.js';

describe('共享状态词汇', () => {
  it('单个状态聚合后返回自身', () => {
    for (const status of OUTCOME_STATUSES) {
      assert.equal(deriveOutcome([status]), status);
    }
  });

  it('空集合表示未发起', () => {
    assert.equal(deriveOutcome([]), 'not_requested');
  });

  it('失败与可用结果混合时降级为 partial', () => {
    assert.equal(deriveOutcome(['failed', 'success']), 'partial');
    assert.equal(deriveOutcome(['failed', 'partial']), 'partial');
    assert.equal(deriveOutcome(['failed', 'not_found']), 'failed');
  });

  it('优先级：partial > success > cancelled > not_found > running > not_requested', () => {
    assert.equal(deriveOutcome(['success', 'partial']), 'partial');
    assert.equal(deriveOutcome(['success', 'cancelled']), 'success');
    assert.equal(deriveOutcome(['cancelled', 'not_found']), 'cancelled');
    assert.equal(deriveOutcome(['not_found', 'running']), 'not_found');
    assert.equal(deriveOutcome(['running', 'not_requested']), 'running');
  });

  it('统计口径固定：succeeded 含 partial，skipped 只含 not_found，pending 含 running/not_requested', () => {
    const summary = summarizeOutcomes([
      'success',
      'partial',
      'failed',
      'cancelled',
      'not_found',
      'running',
      'not_requested',
    ]);
    assert.equal(summary.total, 7);
    assert.equal(summary.completed, 5);
    assert.equal(summary.pending, 2);
    assert.equal(summary.succeeded, 2);
    assert.equal(summary.failed, 1);
    assert.equal(summary.cancelled, 1);
    assert.equal(summary.skipped, 1);
    assert.equal(summary.status, 'partial');
  });

  it('没有可重试原因时不给“继续”入口', () => {
    assert.equal(canResumeFrom('rate_limited'), true);
    assert.equal(canResumeFrom('network_error'), true);
    assert.equal(canResumeFrom('conflict'), true);
    assert.equal(canResumeFrom('user_cancelled'), false);
    assert.equal(canResumeFrom('process_restart'), false);
    assert.equal(canResumeFrom('no_material'), false);
    assert.equal(canResumeFrom(null), false);
  });

  it('原因必须来自枚举，外部数据先校验', () => {
    for (const reason of STOP_REASONS) assert.equal(isStopReason(reason), true);
    assert.equal(isStopReason('随便写的文案'), false);
    assert.equal(isStopReason(undefined), false);
  });

  it('快照可由原因推导是否可继续', () => {
    const snapshot = createMachineSnapshot('scan', 'paused', 'rate_limited', '2026-01-01T00:00:00.000Z');
    assert.equal(snapshot.canResume, true);
    assert.equal(snapshot.machine, 'scan');
    assert.equal(snapshot.state, 'paused');
    assert.equal(createMachineSnapshot('scan', 'stopped', 'user_cancelled', '2026-01-01T00:00:00.000Z').canResume, false);
  });
});

describe('流程相位（LifecyclePhase）', () => {
  it('进行中与终态互斥，idle 两者都不是', () => {
    for (const phase of LIFECYCLE_PHASES) {
      assert.equal(isActivePhase(phase) && isTerminalPhase(phase), false, `${phase} 不能同时是进行中与终态`);
    }
    assert.equal(isActivePhase('idle'), false);
    assert.equal(isTerminalPhase('idle'), false);
    assert.equal(isActivePhase('running'), true);
    assert.equal(isActivePhase('paused'), true);
    assert.equal(isTerminalPhase('done'), true);
    assert.equal(isTerminalPhase('stopped'), true);
  });

  it('结果轴映射到相位：失败/取消停止，成功/未找到完成，运行/未发起保持', () => {
    assert.equal(phaseForOutcome('not_requested'), 'idle');
    assert.equal(phaseForOutcome('running'), 'running');
    assert.equal(phaseForOutcome('success'), 'done');
    assert.equal(phaseForOutcome('partial'), 'done');
    assert.equal(phaseForOutcome('not_found'), 'done');
    assert.equal(phaseForOutcome('failed'), 'stopped');
    assert.equal(phaseForOutcome('cancelled'), 'stopped');
  });

  it('生命周期快照同时给出相位、结果、原因与能否继续', () => {
    const paused = createLifecycleSnapshot('sync', 'paused', null, 'conflict', '2026-01-01T00:00:00.000Z');
    assert.deepEqual(paused, {
      machine: 'sync',
      state: 'paused',
      outcome: null,
      reason: 'conflict',
      canResume: true,
      at: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(createLifecycleSnapshot('sync', 'stopped', 'failed', 'unknown', '2026-01-01T00:00:00.000Z').canResume, false);
  });
});
