import assert from 'node:assert/strict';
import test from 'node:test';
import { ExternalFulltextQueue } from '../../src/app/adapters/external-fulltext-queue.js';

test('外部任务最多同时打开 3 个，其余按顺序排队', () => {
  const queue = new ExternalFulltextQueue(3);
  const opened: string[] = [];
  for (const key of ['a', 'b', 'c', 'd', 'e']) queue.enqueue(key, () => opened.push(key));
  assert.deepEqual(opened, ['a', 'b', 'c'], '超过 3 个应排队等待');
});

test('完成或取消后空出名额，下一项才打开', () => {
  const queue = new ExternalFulltextQueue(3);
  const opened: string[] = [];
  for (const key of ['a', 'b', 'c', 'd']) queue.enqueue(key, () => opened.push(key));
  assert.deepEqual(opened, ['a', 'b', 'c']);

  queue.finish('a');
  assert.deepEqual(opened, ['a', 'b', 'c', 'd'], '释放名额后应打开排队项');
});

test('排队中的条目被取消时不会打开', () => {
  const queue = new ExternalFulltextQueue(1);
  const opened: string[] = [];
  queue.enqueue('a', () => opened.push('a'));
  queue.enqueue('b', () => opened.push('b'));
  assert.deepEqual(opened, ['a']);

  queue.finish('b');
  queue.finish('a');
  assert.deepEqual(opened, ['a'], '已取消的排队项不得再打开');
});

test('同一条目重复入队只打开一次', () => {
  const queue = new ExternalFulltextQueue(3);
  let count = 0;
  queue.enqueue('a', () => count++);
  queue.enqueue('a', () => count++);
  assert.equal(count, 1);
});

test('整体取消后不再打开任何页面', () => {
  const queue = new ExternalFulltextQueue(2);
  const opened: string[] = [];
  queue.enqueue('a', () => opened.push('a'));
  queue.enqueue('b', () => opened.push('b'));
  queue.enqueue('c', () => opened.push('c'));
  queue.cancelAll();
  assert.deepEqual(opened, ['a', 'b']);
});

test('打开失败时释放名额并允许后续项继续', () => {
  const queue = new ExternalFulltextQueue(1);
  const opened: string[] = [];
  queue.enqueue('a', () => {
    throw new Error('打开失败');
  });
  queue.enqueue('b', () => opened.push('b'));
  assert.deepEqual(opened, ['b'], '失败不应永久占用名额');
});
