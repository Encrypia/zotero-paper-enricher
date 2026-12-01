import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ItemRef } from '../../src/contracts/identity.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import { mountScanWindow } from '../../src/ui/dom/scan-window.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { SCAN_FIELDS } from '../../src/ui/types.js';
import { FakeDocument, type FakeElement } from './helpers/fake-dom.js';

const provenance = fixtureProvenance({ provider: 'crossref' });
const items: ItemRef[] = [fixtureItemRef({ itemKey: 'K1' })];

const CNKI = 'https://kns.cnki.net/kns8s/defaultresult/index?kw=%E8%AE%BA%E6%96%87';

function setup() {
  const mock = createMockServices();
  mock.services.storage.readAbstract = async () =>
    succeeded({ text: null, provenance: null, schemaVersion: '1.0.0' }, provenance);
  mock.services.storage.resolveIdentity = async (ref: ItemRef) =>
    succeeded(fixtureIdentity({ item: ref, title: '带机器翻译的学位论文题名', doi: null }), provenance);

  const controller = createScanController({
    services: mock.services,
    label: (item) => `文献 ${item.itemKey}`,
    now: () => '2026-01-02T03:04:05.000Z',
    localFacts: {
      '1/K1': {
        hasFulltext: false,
        route: 'thesis',
        routeHint: '学位论文：摘要与全文用本地 PDF；不查分区/影响因子与引文',
        cnSearch: [{ label: '机构权限检索 CNKI', url: CNKI }],
      },
    },
    createContext: (jobId: string, signal: AbortSignal, onProgress: (update: Partial<import('../../src/contracts/jobs.js').JobProgress>) => void) =>
      createMockJobContext({ jobId, signal, reportProgress: onProgress }),
  });
  controller.setScope({ mode: 'selected_items', items, collection: null });

  const doc = new FakeDocument();
  for (const id of ['config-status', 'progress', 'rows', 'btn-fill', 'btn-cancel', 'btn-retry', 'btn-reset-options', 'progress-log']) {
    doc.addElement(id);
  }
  for (const field of SCAN_FIELDS) doc.addElement(`field-${field}`, 'input');
  doc.addElement('field-journalAbbreviation', 'input');
  doc.addElement('field-journalName', 'input');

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

function mainRow(doc: FakeDocument): FakeElement {
  const row = doc.getElementById('rows')!.children.find(child => child.getAttribute('data-key'));
  assert.ok(row, '缺少条目的主行');
  return row;
}

describe('补全窗口：中文期刊与学位论文的路线说明', () => {
  it('学位论文在题名下直接说明走本地 PDF，不再标成「不支持」', async () => {
    const { doc, controller, dispose } = setup();
    await controller.refreshLocal();
    const row = mainRow(doc);
    const hints = row.findAll(element => element.className === 'cell-hint');
    assert.equal(hints.length, 1);
    assert.match(hints[0]!.textContent, /学位论文/);
    assert.equal(doc.getElementById('rows')!.findAll(element => /不支持/.test(element.textContent)).length, 0);
    dispose();
  });

  it('全文单元格菜单里有机构权限检索入口，点击交给系统浏览器打开', async () => {
    const { doc, controller, dispose, opened } = setup();
    await controller.refreshLocal();
    const row = mainRow(doc);
    const fulltextCell = row.findAll(element => element.className.includes('cell-clickable'))[0];
    assert.ok(fulltextCell, '缺少可点击的全文单元格');
    fulltextCell.fire('click');
    const button = doc.getElementById('rows')!.findAll(element => element.tagName === 'BUTTON' && element.textContent === '机构权限检索 CNKI')[0];
    assert.ok(button, '缺少机构权限检索按钮');
    button.fire('click');
    assert.deepEqual(opened, [CNKI]);
    dispose();
  });
});
