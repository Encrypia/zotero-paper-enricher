import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ItemRef } from '../../src/contracts/identity.js';
import type { JobContext } from '../../src/contracts/jobs.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import { mountScanWindow } from '../../src/ui/dom/scan-window.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { SCAN_FIELDS, createFieldSelection } from '../../src/ui/types.js';
import { FakeDocument, type FakeElement } from './helpers/fake-dom.js';

const provenance = fixtureProvenance({ provider: 'crossref' });
const items: ItemRef[] = [fixtureItemRef({ itemKey: 'K1' })];

function setup() {
  const mock = createMockServices({
    identity: {
      resolve: async (ref: ItemRef, _ctx: JobContext) =>
        succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}`, doi: '10.1000/k1' }), provenance),
      resolveJournal: async () => succeeded(fixtureIdentity().journal, provenance),
    },
  });
  mock.services.storage.readAbstract = async () =>
    succeeded({ text: null, provenance: null, schemaVersion: '1.0.0' }, provenance);
  mock.services.storage.resolveIdentity = async (ref: ItemRef) =>
    succeeded(fixtureIdentity({ item: ref, title: `题名 ${ref.itemKey}`, doi: '10.1000/k1' }), provenance);

  const controller = createScanController({
    services: mock.services,
    label: (item) => `文献 ${item.itemKey}`,
    now: () => '2026-01-02T03:04:05.000Z',
    createContext: (jobId, signal, onProgress) =>
      createMockJobContext({ jobId, signal, reportProgress: onProgress }),
  });
  controller.setScope({ mode: 'selected_items', items, collection: null });

  const doc = new FakeDocument();
  for (const id of ['config-status', 'progress', 'rows', 'btn-fill', 'btn-cancel', 'btn-reset-options']) {
    doc.addElement(id);
  }
  for (const field of SCAN_FIELDS) doc.addElement(`field-${field}`, 'input');

  const opened: string[] = [];
  const dispose = mountScanWindow({
    controller,
    doc: doc.asDomDocument(),
    win: null,
    openExternal: (url) => {
      opened.push(url);
      return true;
    },
  });
  return { doc, controller, dispose, opened };
}

function node(doc: FakeDocument, id: string): FakeElement {
  const element = doc.getElementById(id);
  assert.ok(element, `缺少 #${id}`);
  return element;
}

/** 与 initFields 里的默认值保持一致，避免测试依赖顺序。 */
function scanFields() {
  return createFieldSelection();
}

describe('补全窗口：摘要为空时的手动粘贴入口', () => {
  it('没有摘要的行给出「粘贴」按钮，展开后有 DOI 按钮与输入框', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    assert.equal(controller.state.rows.length, 1);

    const table = node(doc, 'rows');
    const paste = table.buttonByText('粘贴');
    assert.ok(paste, '摘要列应有「粘贴」按钮');

    paste.fire('click');
    const doiButton = table.buttonByText('打开 DOI 页面');
    assert.ok(doiButton, '展开后应有打开 DOI 页面的按钮');
    assert.equal(doiButton.disabled, false);
    assert.ok(table.firstByTag('textarea'), '展开后应有粘贴输入框');
    assert.ok(table.buttonByText('保存摘要'), '展开后应有保存按钮');
    dispose();
  });

  it('点「打开 DOI 页面」用 doi.org 链接打开浏览器', async () => {
    const { doc, controller, dispose, opened } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    table.buttonByText('粘贴')?.fire('click');
    table.buttonByText('打开 DOI 页面')?.fire('click');
    assert.deepEqual(opened, ['https://doi.org/10.1000/k1']);
    dispose();
  });

  it('粘贴后保存写库，行内摘要变成字数并收起手动入口', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const table = node(doc, 'rows');
    const text = '手动粘贴的摘要正文，长度足够通过校验。'.repeat(3);

    table.buttonByText('粘贴')?.fire('click');
    const textarea = table.firstByTag('textarea');
    assert.ok(textarea);
    textarea.value = text;
    textarea.fire('input');
    table.buttonByText('保存摘要')?.fire('click');
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(controller.state.rows[0]?.existingAbstract, text);
    const cells = node(doc, 'rows').findAll((element) => element.tag === 'span');
    assert.ok(
      cells.some((cell) => cell.textContent === `${text.length} 字`),
      '摘要列应显示字数',
    );
    assert.equal(node(doc, 'rows').buttonByText('粘贴'), null, '有摘要后不再显示手动入口');
    dispose();
  });

  it('已选字段仍是默认值（防止测试与界面默认值脱节）', () => {
    assert.deepEqual(scanFields(), {
      abstract: true,
      fulltext: true,
      citations: true,
      metrics: true,
    });
  });
});
