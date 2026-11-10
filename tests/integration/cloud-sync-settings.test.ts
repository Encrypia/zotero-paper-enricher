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
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0]!.textContent, '清理冲突归档并重写云端快照');
  assert.equal((await sync.sync()).kind, 'ok'); assert.equal(stale.disabled, true); assert.equal(reset.disabled, true);
  const checkbox = root.findAll(node => node.tag === 'input' && node !== stale)[0]!; assert.equal(checkbox.checked, true); assert.equal(checkbox.disabled, false); checkbox.checked = false; checkbox.fire('change');
  assert.equal(sync.enabled(), false);
  dispose();
});
