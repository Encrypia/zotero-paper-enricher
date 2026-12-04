import assert from 'node:assert/strict';
import test from 'node:test';
import { institutionSettings, disposeInstitutionSettings } from '../../src/ui/dom/institution-settings.js';
import type { InstitutionAccess } from '../../src/ui/institution-access.js';
import type { DomDocument } from '../../src/ui/dom/dom-types.js';
import { FakeDocument, FakeElement } from './helpers/fake-dom.js';

function stubAccess() {
  const state = { concurrency: 3, enabled: true, dir: 'E:\\Download', refreshed: 0 };
  const access = {
    externalConcurrency: () => state.concurrency,
    setExternalConcurrency: (value: number) => { state.concurrency = value; },
    downloadState: () => ({ enabled: state.enabled, dir: state.dir }),
    setDownloadEnabled: (value: boolean) => { state.enabled = value; },
    setDownloadDir: (value: string) => { state.dir = value; },
    refreshDownloadDir: async () => { state.refreshed += 1; return { dir: 'E:\\Downloads' }; },
  } as unknown as InstitutionAccess;
  return { access, state };
}

test('查找全文（外部浏览器）设置：只有并发数与下载检测，没有认证渠道/账号/密码', () => {
  const { access } = stubAccess();
  const doc = new FakeDocument();
  const host = institutionSettings(doc as unknown as DomDocument, access) as unknown as FakeElement;
  assert.equal(host.findAll((node) => node.tag === 'h3')[0]!.textContent, '查找全文（外部浏览器）');
  const text = host.textContent ?? '';
  assert.equal(/认证渠道/.test(text), false);
  assert.equal(/账号/.test(text), false);
  assert.equal(/密码/.test(text), false);
  const rows = host.findAll((node) => node.className === 'institution-setting-row');
  assert.equal(rows.length, 1, '只剩「外部浏览器并发」一行');
  assert.equal(rows[0]!.children[0]!.textContent, '外部浏览器并发');
  assert.deepEqual(host.findAll((node) => node.tag === 'button').map((node) => node.textContent), ['获取']);
  const checkbox = host.findAll((node) => node.getAttribute('type') === 'checkbox');
  assert.equal(checkbox.length, 1);
  assert.equal(checkbox[0]!.getAttribute('aria-label'), '开启浏览器下载PDF检测');
  disposeInstitutionSettings(access);
});

test('外部浏览器并发：默认 3，范围 1–10，改动立即保存', () => {
  const { access, state } = stubAccess();
  const doc = new FakeDocument();
  const host = institutionSettings(doc as unknown as DomDocument, access) as unknown as FakeElement;
  const concurrency = host.findAll((node) => node.className === 'institution-setting-row')[0]!.children[1]!;
  assert.equal(concurrency.getAttribute('type'), 'number');
  assert.equal(concurrency.value, '3');
  concurrency.value = '5'; concurrency.fire('change');
  assert.equal(state.concurrency, 5);
  concurrency.value = '99'; concurrency.fire('change');
  assert.equal(state.concurrency, 10); assert.equal(concurrency.value, '10');
  concurrency.value = '0'; concurrency.fire('change');
  assert.equal(state.concurrency, 1); assert.equal(concurrency.value, '1');
});

test('浏览器下载检测：开关、手动目录、获取目录都写回 access', async () => {
  const { access, state } = stubAccess();
  const doc = new FakeDocument();
  const host = institutionSettings(doc as unknown as DomDocument, access) as unknown as FakeElement;
  const checkbox = host.findAll((node) => node.getAttribute('type') === 'checkbox')[0]!;
  assert.equal(checkbox.checked, true);
  checkbox.checked = false; checkbox.fire('change');
  assert.equal(state.enabled, false);
  const dirInput = host.findAll((node) => node.getAttribute('aria-label') === '浏览器下载目录')[0]!;
  dirInput.value = 'D:\\PDF'; dirInput.fire('change');
  assert.equal(state.dir, 'D:\\PDF');
  const refresh = host.findAll((node) => node.tag === 'button')[0]!;
  refresh.fire('click');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.refreshed, 1);
  assert.equal(dirInput.value, 'E:\\Downloads');
});
