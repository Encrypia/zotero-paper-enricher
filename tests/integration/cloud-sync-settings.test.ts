import assert from 'node:assert/strict';
import test from 'node:test';
import { mountCloudSyncSettings } from '../../src/app/windows/cloud-sync-settings.js';
import { createCloudSync } from '../../src/app/cloud-sync.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { encodeSyncDocument, type SyncSnapshot } from '../../src/app/cloud-sync-model.js';
import { FakeDocument, FakeElement } from '../ui/helpers/fake-dom.js';
import type { DomElement } from '../../src/ui/dom/dom-types.js';

test('设置仅展示默认开启选项；后台恢复阻止旧表单覆盖并可关闭同步', async () => {
  const prefs = createMemoryPrefAccess(); let data: SyncSnapshot = { 'ui:batchSize': 5 };
  const sync = createCloudSync({ prefs, local: { async capture() { return data; }, async apply(next) { data = next; } }, connect: async () => ({ identity: 'fake', request: async () => ({ status: 200, etag: '"1"', body: encodeSyncDocument({ 'ui:batchSize': 8 }) }) }) });
  const doc = new FakeDocument(), root = doc.addElement('sections'), reset = doc.addElement('btn-reset', 'button');
  const stale = new FakeElement('input'); root.append(stale);
  // This local fake adds native selector support needed by this component only.
  const originalCreate = doc.createElement.bind(doc);
  doc.createElement = tag => { const element = originalCreate(tag); element.querySelectorAll = selector => element.findAll(child => selector.split(',').includes(child.tag)); return element; };
  doc.createElementNS = (_namespace, tag) => doc.createElement(tag);
  root.querySelectorAll = selector => root.findAll(child => selector.split(',').includes(child.tag));
  const dispose = mountCloudSyncSettings(doc.asDomDocument(), root as unknown as DomElement, { sync, describe: () => ({ directory: 'https://example.invalid/dav/zotero/paper-enricher-sync/', username: 'test-only@example.invalid' }) });
  // 只取叶子节点：父节点的 textContent 现在会聚合子节点，直接拼接会把同一段文字数两遍。
  const text = root.findAll(node => !node.children.length).map(node => node.textContent).join(' ');
  assert.match(text.trim(), /^开启云同步/);
  const buttons = root.findAll(node => node.tag === 'button');
  assert.equal(buttons.length, 1, '没有传入笔记同步入口时只保留原有按钮');
  assert.equal(buttons[0]!.textContent, '清理冲突归档并重写云端快照');
  assert.equal((await sync.sync()).kind, 'ok'); assert.equal(stale.disabled, true); assert.equal(reset.disabled, true);
  const checkbox = root.findAll(node => node.tag === 'input' && node !== stale)[0]!; assert.equal(checkbox.checked, true); assert.equal(checkbox.disabled, false); checkbox.checked = false; checkbox.fire('change');
  assert.equal(sync.enabled(), false);
  dispose();
});

test('笔记同步入口：复选框写入开关，三个按钮分别调用迁移/还原/清理', async () => {
  const prefs = createMemoryPrefAccess();
  const sync = createCloudSync({ prefs, local: { async capture() { return { 'ui:batchSize': 5 }; }, async apply() { /* noop */ } }, connect: async () => ({ identity: 'fake', request: async () => ({ status: 200, etag: '"1"', body: encodeSyncDocument({ 'ui:batchSize': 5 }) }) }) });
  const doc = new FakeDocument(), root = doc.addElement('sections');
  const originalCreate = doc.createElement.bind(doc);
  doc.createElement = tag => { const element = originalCreate(tag); element.querySelectorAll = selector => element.findAll(child => selector.split(',').includes(child.tag)); return element; };
  doc.createElementNS = (_namespace, tag) => doc.createElement(tag);
  root.querySelectorAll = selector => root.findAll(child => selector.split(',').includes(child.tag));

  let enabled = false;
  const calls: string[] = [];
  const note = {
    enabled: () => enabled,
    setEnabled: (value: boolean) => { enabled = value; calls.push(`set:${value}`); },
    migrate: async () => { calls.push('migrate'); return { note: true, pruned: 3 }; },
    pull: async () => { calls.push('pull'); return { applied: 2, conflicts: [] }; },
    cleanup: async () => { calls.push('cleanup'); return 7; },
  };
  mountCloudSyncSettings(doc.asDomDocument(), root as unknown as DomElement, { sync, describe: () => ({ directory: 'https://example.invalid/dav/zotero/paper-enricher-sync/', username: 'u' }), note });

  const buttons = root.findAll(node => node.tag === 'button');
  assert.deepEqual(buttons.map(button => button.textContent), ['清理冲突归档并重写云端快照', '立即迁移到笔记', '从笔记还原', '清理插件笔记']);
  const checkboxes = root.findAll(node => node.tag === 'input');
  assert.equal(checkboxes.length, 2, '云同步 + 笔记同步两个复选框');
  const toggle = checkboxes[1]!;
  assert.equal(toggle.checked, false);
  toggle.checked = true; toggle.fire('change');
  assert.deepEqual(calls, ['set:true']);
  assert.match(root.findAll(node => !node.children.length).map(node => node.textContent).join(' '), /重启 Zotero/);

  buttons[1]!.fire('click');
  await new Promise(resolve => setTimeout(resolve, 5));
  buttons[2]!.fire('click');
  await new Promise(resolve => setTimeout(resolve, 5));
  buttons[3]!.fire('click');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(calls, ['set:true', 'migrate', 'pull', 'cleanup']);
  const text = root.findAll(node => !node.children.length).map(node => node.textContent).join(' ');
  assert.match(text, /已删除 7 条插件笔记/);
});
