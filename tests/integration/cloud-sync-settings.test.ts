import assert from 'node:assert/strict';
import test from 'node:test';
import { mountCloudSyncSettings } from '../../src/app/windows/cloud-sync-settings.js';
import { FakeDocument } from '../ui/helpers/fake-dom.js';
import type { DomElement } from '../../src/ui/dom/dom-types.js';

test('设置顶部只有一个「开启插件信息云同步」复选框，勾选/取消都立即生效', async () => {
  const doc = new FakeDocument();
  const root = doc.addElement('sections');
  const status = doc.addElement('config-status', 'p');
  const checkbox = doc.addElement('chk-note-sync', 'input');
  const originalCreate = doc.createElement.bind(doc);
  doc.createElement = tag => originalCreate(tag);
  doc.createElementNS = (_namespace, tag) => doc.createElement(tag);
  root.querySelectorAll = () => [];

  let enabled = false;
  const calls: Array<{ value: boolean }> = [];
  const handle = {
    note: {
      enabled: () => enabled,
      setEnabled: async (value: boolean) => { calls.push({ value }); enabled = value; return { migrated: value, pruned: value ? 7 : 0 }; },
    },
  };
  const dispose = mountCloudSyncSettings(doc.asDomDocument(), root as unknown as DomElement, handle);
  assert.equal((checkbox as unknown as { checked: boolean }).checked, false, '初始未勾选');

  assert.equal(root.findAll(node => node.tag === 'button').length, 0, '不再有任何同步按钮');

  const input = checkbox as unknown as { checked: boolean; fire(type: string): void };
  input.checked = true;
  input.fire('change');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(calls, [{ value: true }]);
  assert.match(status.textContent, /已开启/);
  assert.match(status.textContent, /不需要额外点击|自动解码/);

  input.checked = false;
  input.fire('change');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(calls, [{ value: true }, { value: false }]);
  assert.match(status.textContent, /已关闭/);
  dispose();
});

test('同一行的「完整推送」按钮会调用 pushAll 并报告结果', async () => {
  const doc = new FakeDocument();
  const root = doc.addElement('sections');
  const status = doc.addElement('config-status', 'p');
  doc.addElement('chk-note-sync', 'input');
  const pushButton = doc.addElement('btn-push-notes', 'button');
  const originalCreate = doc.createElement.bind(doc);
  doc.createElement = tag => originalCreate(tag);
  doc.createElementNS = (_namespace: string, tag: string) => doc.createElement(tag);
  root.querySelectorAll = () => [];

  let pushes = 0;
  const handle = {
    note: {
      enabled: () => true,
      setEnabled: async () => ({ migrated: true, pruned: 0 }),
      pushAll: async () => { pushes += 1; return { notes: 900, written: 1, skipped: 899, orphans: 408, skippedOrphans: 3 }; },
    },
  };
  const dispose = mountCloudSyncSettings(doc.asDomDocument(), root as unknown as DomElement, handle);
  const button = pushButton as unknown as { fire(type: string): void; disabled: boolean };
  button.fire('click');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(pushes, 1, '点一次就完整推送一次');
  assert.match(status.textContent ?? '', /写入 1 条/);
  assert.match(status.textContent ?? '', /899/);
  assert.equal(button.disabled, false, '结束后按钮恢复可用');
  dispose();
});
