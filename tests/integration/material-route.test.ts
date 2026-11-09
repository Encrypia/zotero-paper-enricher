import assert from 'node:assert/strict';
import test from 'node:test';
import { collectLocalMaterials } from '../../src/app/material.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import type { PdfTextSource } from '../../src/modules/abstract/index.js';

function setup(itemType: string, language: string | null) {
  const mock = createMockServices();
  mock.services.identity.resolve = async () => succeeded(fixtureIdentity({ title: '中文文献题名' }), fixtureProvenance());
  mock.services.storage.readAbstract = async () =>
    succeeded({ text: null, provenance: null, schemaVersion: '1.0.0' }, fixtureProvenance());
  return {
    services: mock.services,
    pdfText: {} as PdfTextSource,
    inspectItem: async () => ({
      itemType,
      title: '中文文献题名',
      hasFulltext: false,
      fulltextPages: null,
      journalTitle: null,
      language,
      doi: null,
      university: itemType === 'thesis' ? '清华大学' : null,
    }),
  };
}

test('学位论文不再被当成「不支持非期刊论文」，路线标为 thesis', async () => {
  const options = setup('thesis', 'zh-CN');
  const [entry] = await collectLocalMaterials([fixtureItemRef()], createMockJobContext(), { ...options, includeFulltext: false });
  assert.equal(entry!.unsupportedReason ?? null, null);
  assert.equal(entry!.route, 'thesis');
  assert.equal(entry!.university, '清华大学');
});

test('其他条目类型仍明确说明不支持，并给出可处理范围', async () => {
  const options = setup('book', null);
  const [entry] = await collectLocalMaterials([fixtureItemRef()], createMockJobContext(), { ...options, includeFulltext: false });
  assert.match(entry!.unsupportedReason ?? '', /只处理期刊论文与学位论文/);
});

test('中文期刊按 language 判定走中文路线', async () => {
  const options = setup('journalArticle', 'zh-CN');
  const [entry] = await collectLocalMaterials([fixtureItemRef()], createMockJobContext(), { ...options, includeFulltext: false });
  assert.equal(entry!.route, 'chinese-journal');
});
