import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createNullLogger } from '../../src/contracts/logging.js';
import type { AppEvents } from '../../src/core/events.js';
import { createEventBus } from '../../src/core/events.js';
import {
  createStateMachine,
  IllegalTransitionError,
  toMermaid,
  validateMachineDefinition,
  type MachineDefinition,
} from '../../src/core/fsm.js';

type Phase = 'idle' | 'running' | 'done' | 'failed';
type Event = 'start' | 'finish' | 'fail' | 'reset';

function definition(): MachineDefinition<Phase, Event> {
  return {
    id: 'demo',
    states: ['idle', 'running', 'done', 'failed'],
    initial: 'idle',
    transitions: {
      idle: { start: 'running' },
      running: { finish: 'done', fail: 'failed' },
    },
    terminal: ['done', 'failed'],
  };
}

describe('显式状态机', () => {
  it('按转移表推进，并报告当前允许的事件', () => {
    const machine = createStateMachine(definition());
    assert.equal(machine.state(), 'idle');
    assert.deepEqual(machine.allowed(), ['start']);
    assert.equal(machine.can('finish'), false);

    assert.equal(machine.dispatch('start'), 'running');
    assert.deepEqual(machine.allowed(), ['finish', 'fail']);
    assert.equal(machine.dispatch('finish'), 'done');
    assert.deepEqual(machine.allowed(), []);
  });

  it('strict 下非法转移抛错并给出允许的事件', () => {
    const machine = createStateMachine(definition(), { strict: true });
    assert.throws(
      () => machine.dispatch('finish'),
      (error: unknown) => {
        assert.ok(error instanceof IllegalTransitionError);
        assert.equal(error.machine, 'demo');
        assert.equal(error.from, 'idle');
        assert.equal(error.event, 'finish');
        assert.deepEqual(error.allowed, ['start']);
        return true;
      },
    );
    assert.equal(machine.state(), 'idle');
  });

  it('非 strict 下非法转移被记录、状态不变、不发转移事件', () => {
    const events = createEventBus<AppEvents>();
    const transitions: string[] = [];
    const illegal: string[] = [];
    const machine = createStateMachine(definition(), {
      logger: createNullLogger(),
      events,
      onTransition: (info) => transitions.push(`${info.from}->${info.to}`),
      onIllegalTransition: (error) => illegal.push(`${error.from}:${error.event}`),
    });
    events.on('state:transition', (payload) => transitions.push(`event:${payload.machine}`));

    assert.equal(machine.dispatch('finish'), 'idle');
    assert.deepEqual(illegal, ['idle:finish']);
    assert.deepEqual(transitions, []);

    machine.dispatch('start');
    // 事件先广播（外部可观测），随后触发内部 onTransition 回调。
    assert.deepEqual(transitions, ['event:demo', 'idle->running']);
  });

  it('构造时校验定义：未知初始状态、未知目标状态、空 id 都拒绝', () => {
    assert.throws(
      () => createStateMachine({ ...definition(), initial: 'nope' as Phase }),
      /初始状态 nope 不在 states/,
    );
    assert.throws(
      () =>
        createStateMachine({
          ...definition(),
          transitions: { idle: { start: 'ghost' as Phase } },
        }),
      /目标状态不在 states/,
    );
    assert.throws(() => createStateMachine({ ...definition(), id: ' ' }), /id 不能为空/);
    assert.doesNotThrow(() => validateMachineDefinition(definition()));
  });

  it('快照带机器名与停止原因，可判断是否可继续', () => {
    const machine = createStateMachine(definition(), { now: () => '2026-01-02T03:04:05.000Z' });
    machine.dispatch('start');
    const snapshot = machine.snapshot('rate_limited');
    assert.deepEqual(snapshot, {
      machine: 'demo',
      state: 'running',
      reason: 'rate_limited',
      canResume: true,
      at: '2026-01-02T03:04:05.000Z',
    });
    assert.equal(machine.snapshot('user_cancelled').canResume, false);
  });

  it('reset 回到初始状态', () => {
    const machine = createStateMachine(definition());
    machine.dispatch('start');
    assert.equal(machine.reset(), 'idle');
    assert.equal(machine.state(), 'idle');
  });

  it('可由转移表生成 Mermaid 图', () => {
    const mermaid = toMermaid(definition(), { title: '演示' });
    assert.match(mermaid, /^stateDiagram-v2/);
    assert.match(mermaid, /\[\*\] --> idle/);
    assert.match(mermaid, /idle --> running: start/);
    assert.match(mermaid, /running --> done: finish/);
    assert.match(mermaid, /done --> \[\*\]/);
    assert.match(mermaid, /failed --> \[\*\]/);
  });
});
