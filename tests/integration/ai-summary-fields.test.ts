import assert from 'node:assert/strict';
import test from 'node:test';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { createMockServices, fixtureMaterial, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createAiUsage } from '../../src/contracts/ai.js';
import { succeeded } from '../../src/contracts/results.js';
import { collectLocalMaterials, enrichAiItems } from '../../src/app/material.js';
import { inspectLocalItem } from '../../src/app/local-item-facts.js';
import { generateAiKeywordIndex } from '../../src/app/ai-keywords.js';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { aiTagTerms } from '../../src/ui/display.js';
import { scanItems, scanLocalItems } from '../../src/ui/scan.js';
import { createFieldSelection } from '../../src/ui/types.js';

const ref = { libraryId: 1, itemKey: 'PAPER' };
const ctx = () => createMockJobContext();

test('全文状态只检查附件，不读取 PDF；非期刊论文在收集和抓取阶段被拦截', async () => {
  const zotero = createFakeZotero({ items: [
    { key: 'PAPER', itemType: 'journalArticle', attachments: [{ key: 'PDF', contentType: 'application/pdf', fileExists: true }] },
    { key: 'THESIS', itemType: 'thesis' },
    { key: 'BOOK', itemType: 'book' },
  ] });
  const { services, recorder } = createMockServices();
  services.storage.readAbstract = async () => succeeded({ text: 'Abstract about SPR protein arrays.', provenance: fixtureProvenance(), schemaVersion: 'test' }, fixtureProvenance());
  let reads = 0;
  const entries = await collectLocalMaterials([ref, { ...ref, itemKey: 'THESIS' }, { ...ref, itemKey: 'BOOK' }], ctx(), {
    services, includeFulltext: false, inspectItem: item => inspectLocalItem(zotero, item),
    pdfText: { readFirstPages: async () => { reads++; throw new Error('PDF must not be opened'); } },
  });
  assert.equal(reads, 0);
  assert.equal(entries[0]!.hasFulltext, true);
  assert.equal(entries[0]!.material?.locatedText, null);
  // 学位论文现在走本地 PDF 路线，只有其他类型才算不支持。
  assert.equal(entries[1]!.unsupportedReason ?? null, null);
  assert.equal(entries[1]!.route, 'thesis');
  assert.match(entries[2]!.unsupportedReason ?? '', /只处理期刊论文与学位论文/);
  recorder.calls.length = 0;
  const deps = { services, supportsItem: async () => false };
  for (const outcome of [await scanLocalItems([ref], ctx(), deps), await scanItems([ref], createFieldSelection(), ctx(), deps)]) {
    assert.match(outcome.items[0]!.unsupportedReason ?? '', /只处理期刊论文与学位论文/);
  }
  assert.equal(recorder.calls.length, 0, '不支持的类型不能触发服务查询');
});

test('AI 关键词经过真实预览凭据生成并独立写入存储，普通标签不参与、不改动', async () => {
  const { services } = createMockServices();
  services.ai.generateStructured = async <T>(request: import('../../src/contracts/ai.js').AiStructuredRequest) => {
    assert.equal(request.confirmation?.previewId, 'mock-preview');
    assert.deepEqual(request.materials.map(material => material.kind), ['abstract']);
    return succeeded({ value: { terms: [
      { term: 'SPR', category: 'methods', evidenceRefs: ['abstract'] },
      { term: 'protein array', category: 'topics', evidenceRefs: ['abstract'] },
      { term: '这是一整句阅读价值。', category: 'conclusions', evidenceRefs: ['abstract'] },
    ] } as T, model: 'mock', promptVersion: 'test', generatedAt: ctx().now(), cached: false, usage: createAiUsage() }, fixtureProvenance());
  };
  const result = await generateAiKeywordIndex(fixtureMaterial(), services.ai, ctx());
  assert.ok(result.value);
  assert.deepEqual(aiTagTerms(result.value).sort(), ['SPR', 'protein array'].sort());
  const zotero = createFakeZotero({ items: [{ key: ref.itemKey, itemType: 'journalArticle', tags: ['/unread', '来源：刘紫威学位论文'] }] });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  const saved = await app.services.storage.keywords!.writeItemIndex(ref, result.value, ctx());
  assert.equal(saved.value?.status, 'written');
  const reopened = await enrichAiItems([{ item: ref, material: fixtureMaterial() }], app.services, ctx());
  assert.deepEqual(reopened[0]!.keywords?.sort(), ['SPR', 'protein array'].sort());
  const raw = await zotero.Items!.getByLibraryAndKeyAsync(1, ref.itemKey);
  assert.ok(raw);
  assert.deepEqual(raw.getTags().map(tag => tag.tag), ['/unread', '来源：刘紫威学位论文']);
});
