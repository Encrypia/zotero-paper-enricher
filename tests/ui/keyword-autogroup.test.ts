import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createKeywordIndex } from '../../src/contracts/keywords.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { fixtureMaterial, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { createFakeZotero } from '../integration/helpers/fake-runtime.js';
import { createTermLibrary } from '../../src/app/term-library.js';
import { createAiController } from '../../src/ui/ai-controller.js';
import { createMemoryPreferenceStore } from '../../src/ui/settings-state.js';
import { mountTermsWindow } from '../../src/ui/dom/terms-window.js';
import { groupSimilarTerms, termKey } from '../../src/ui/terms.js';
import { FakeDocument } from './helpers/fake-dom.js';

const provenance = fixtureProvenance({ provider: 'mock' });

function term(value: string) {
  return { term: value, normalized: termKey(value), source: 'model' as const, language: null, evidenceRefs: [] };
}

function keywordIndex(...values: string[]) {
  return createKeywordIndex({ provenance, topics: values.map(term) });
}

function setup() {
  const app = createPaperEnricherApp({ zotero: createFakeZotero(), inMemory: true });
  const library = createTermLibrary(app.services.storage.keywords, createMemoryPrefAccess());
  return { app, library };
}

const tick = (rounds = 8) => new Promise<void>(async (resolve) => {
  for (let index = 0; index < rounds; index += 1) await new Promise(done => setTimeout(done, 3));
  resolve();
});

describe('相似词条分组（只给候选，合并由用户决定）', () => {
  it('把互相相似的词分成一组，单个词不返回', () => {
    const groups = groupSimilarTerms(['Raman spectroscopy', 'Raman spectroscopies', 'SERS probes', 'SERS probe']);
    assert.equal(groups.length, 2);
    assert.deepEqual(groups[0], ['Raman spectroscopy', 'Raman spectroscopies']);
    assert.deepEqual(groups[1], ['SERS probes', 'SERS probe']);
    assert.deepEqual(groupSimilarTerms(['Nature', 'Science']), [], '不相似时不产生分组');
  });

  it('按 termKey 去重，空值忽略', () => {
    const groups = groupSimilarTerms(['Raman spectroscopy', 'raman  spectroscopy', 'Raman spectroscopies', '  ']);
    assert.equal(groups.length, 1);
    assert.equal(groups[0]!.length, 2);
  });
});

describe('AI 总结：自动加入词表', () => {
  function controllerFor(library: ReturnType<typeof setup>['library'], keywords: string[]) {
    const mock = createMockServices();
    const written = async () =>
      succeeded({ status: 'written' as const, writtenFields: [], reason: null, conflictPreview: null, undoToken: null }, provenance);
    // 控制器写的是条目关键词索引，用 mock 存储；词表本身用真实（内存）存储。
    mock.services.storage.keywords = {
      readVocabulary: async () => succeeded(null, provenance),
      writeVocabulary: written,
      readItemIndex: async () => succeeded(null, provenance),
      writeItemIndex: async () => written(),
    };
    return createAiController({
      services: mock.services,
      preferences: createMemoryPreferenceStore(),
      termLibrary: library,
      generateKeywords: async () => succeeded(keywordIndex(...keywords), provenance),
    });
  }

  it('勾选后新词直接进词表，临时容器保持为空', async () => {
    const { library } = setup();
    const controller = controllerFor(library, ['Raman spectroscopy', 'SERS']);
    controller.setAutoAcceptTerms(true);
    // AI 标签默认已关闭（界面列已删），这里显式打开验证词表写入。
    controller.setOutput('keywords', true);
    controller.setItems([{ item: { libraryId: 1, itemKey: 'AUTO1' }, material: fixtureMaterial() }]);
    await controller.startSummary();

    assert.equal(controller.state.results[0]?.keywordStatus, 'success');
    assert.deepEqual(controller.state.newTerms.terms, [], '不进临时容器');
    const saved = await library.list(createMockJobContext());
    assert.deepEqual(saved.map(entry => entry.term).sort(), ['Raman spectroscopy', 'SERS']);
    controller.dispose();
  });

  it('未勾选时新词仍进临时容器', async () => {
    const { library } = setup();
    const controller = controllerFor(library, ['Raman spectroscopy']);
    // 不自动加入词表：新词进临时容器（AI 标签默认关闭，这里显式打开）。
    controller.setOutput('keywords', true);
    controller.setItems([{ item: { libraryId: 1, itemKey: 'MANUAL1' }, material: fixtureMaterial() }]);
    await controller.startSummary();

    assert.deepEqual(controller.state.newTerms.terms, ['raman spectroscopy'], '容器里存归一化后的词');
    assert.equal((await library.list(createMockJobContext())).length, 0);
    controller.dispose();
  });
});

describe('词表：一键查找相似词条并选择主词条', () => {
  function mount() {
    const { library } = setup();
    const controller = createAiController({
      services: createMockServices().services,
      preferences: createMemoryPreferenceStore(),
      termLibrary: library,
    });
    const doc = new FakeDocument();
    for (const id of [
      'terms', 'status', 'view', 'capacity', 'merge-box', 'merge-target', 'merge-label', 'count',
      'btn-add', 'new-term', 'btn-merge', 'btn-merge-cancel', 'btn-find-similar',
      'similar-box', 'similar-groups', 'similar-hint',
    ]) doc.addElement(id);
    doc.getElementById('view')!.value = 'saved';
    const dispose = mountTermsWindow({ controller, termLibrary: library, doc: doc.asDomDocument() });
    return { doc, library, controller, dispose };
  }

  it('分组后选主词条合并，其余词成为别名', async () => {
    const { doc, library, controller, dispose } = mount();
    await library.add('Raman spectroscopy', createMockJobContext());
    await library.add('Raman spectroscopies', createMockJobContext());
    await library.add('SERS', createMockJobContext());
    // 词表变了要让窗口重读（切一次视图即会 render 并刷新 saved）。
    doc.getElementById('view')!.fire('change');
    await tick();

    const box = doc.getElementById('similar-box')!;
    assert.equal(box.hidden, true, '默认收起');
    doc.getElementById('btn-find-similar')!.fire('click');
    assert.equal(box.hidden, false);
    assert.match(doc.getElementById('similar-hint')!.textContent, /发现 1 组相似词条/);

    const group = doc.getElementById('similar-groups')!.children[0]!;
    const select = group.firstByTag('select')!;
    select.value = 'Raman spectroscopies';
    group.buttonByText('合并')!.fire('click');
    await tick(20);

    const entries = await library.list(createMockJobContext());
    const main = entries.find(entry => termKey(entry.term) === termKey('Raman spectroscopies'));
    assert.ok(main, '主词条保留');
    assert.ok(main!.aliases.some(alias => termKey(alias) === termKey('Raman spectroscopy')), '副词条进别名');
    assert.ok(!entries.some(entry => termKey(entry.term) === termKey('Raman spectroscopy')), '副词条不再是独立词条');
    dispose();
    controller.dispose();
  });

  it('没有相似词时给出提示而不是空面板', async () => {
    const { doc, library, controller, dispose } = mount();
    await library.add('Nature', createMockJobContext());
    doc.getElementById('view')!.fire('change');
    await tick();
    doc.getElementById('btn-find-similar')!.fire('click');
    assert.equal(doc.getElementById('similar-box')!.hidden, false);
    assert.match(doc.getElementById('similar-hint')!.textContent, /没有发现相似词条/);
    dispose();
    controller.dispose();
  });
});
