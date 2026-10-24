import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import { createJournalIdentity, createWorkIdentity } from '../../src/contracts/identity.js';
import { createKeywordIndex, type KeywordIndex } from '../../src/contracts/keywords.js';
import type { AiNote } from '../../src/contracts/notes.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import {
  FIXTURE_TIME,
  fixtureItemRef,
  fixtureMaterial,
  fixtureProvenance,
} from '../../src/contracts/mocks/index.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import type { Recommendation } from '../../src/contracts/recommendations.js';
import { createAiController } from '../../src/ui/ai-controller.js';
import {
  buildRecommendationRequest,
  classifyCandidate,
  createRecommendController,
} from '../../src/ui/recommend-controller.js';
import { createMemoryPreferenceStore } from '../../src/ui/settings-state.js';
import { itemKeyOf } from '../../src/ui/types.js';

const provenance = fixtureProvenance({ provider: 'mock' });

function aiNote(): AiNote {
  return {
    oneLine: '一句话简记',
    problem: null,
    method: null,
    keyFindings: [],
    limitations: [],
    readingValue: null,
    unknownFields: ['method'],
    evidenceRefs: [],
    abstractOnly: true,
    authorClaims: [],
    aiInterpretation: [],
    model: 'mock-model',
    promptVersion: '1',
    materialHash: 'a'.repeat(64),
    generatedAt: FIXTURE_TIME,
    coverage: 'abstract_only',
    schemaVersion: CONTRACTS_VERSION,
  };
}

function keywordIndex(topics: string[]): KeywordIndex {
  return createKeywordIndex({
    provenance,
    topics: topics.map((term) => ({
      term,
      normalized: term,
      language: 'zh',
      source: 'model',
      evidenceRefs: [],
    })),
  });
}

function aiSetup(options: { topics?: string[]; capacity?: number; limit?: number | null; writeTags?: boolean } = {}) {
  const topics = options.topics ?? ['主题一'];
  const mock = createMockServices({
    notes: {
      buildNote: async () => succeeded(aiNote(), provenance),
    },
    keywords: {
      buildIndex: async () => succeeded(keywordIndex(topics), provenance),
      search: async () => succeeded([], provenance),
    },
  });
  const preferences = createMemoryPreferenceStore({
    usageLimitCharacters: options.limit ?? 100_000,
    newTermCapacity: options.capacity ?? 20,
    writeZoteroTags: options.writeTags ?? false,
  });
  const controller = createAiController({
    services: mock.services,
    preferences,
    now: () => FIXTURE_TIME,
    createContext: (jobId, signal, onProgress) =>
      createMockJobContext({ jobId, signal, reportProgress: onProgress }),
  });
  return { controller, mock, preferences };
}

describe('AI 窗口：预览与确认闸门', () => {
  it('没有材料预览时不发起任何 AI 调用', async () => {
    const { controller, mock } = aiSetup();
    controller.setItems([{ item: fixtureItemRef({ itemKey: 'A1' }), material: fixtureMaterial() }]);
    await controller.run();
    assert.equal(mock.recorder.countOf('notes', 'buildNote'), 0);
    assert.match(controller.state.messages.at(-1)?.text ?? '', /材料预览/);
  });

  it('预览后未确认仍然不发送', async () => {
    const { controller, mock } = aiSetup();
    controller.setItems([{ item: fixtureItemRef({ itemKey: 'A1' }), material: fixtureMaterial() }]);
    await controller.previewMaterials();
    assert.equal(mock.recorder.countOf('ai', 'previewMaterials'), 1);
    assert.ok(controller.state.preview);
    assert.equal(controller.state.confirmedAt, null);
    await controller.run();
    assert.equal(mock.recorder.countOf('notes', 'buildNote'), 0);
    assert.match(controller.state.messages.at(-1)?.text ?? '', /确认发送/);
  });

  it('确认后批量生成并写入简记', async () => {
    const { controller, mock } = aiSetup();
    controller.setItems([
      { item: fixtureItemRef({ itemKey: 'A1' }), material: fixtureMaterial() },
      { item: fixtureItemRef({ itemKey: 'A2' }), material: fixtureMaterial() },
    ]);
    await controller.previewMaterials();
    controller.confirmSend();
    await controller.run();
    assert.equal(mock.recorder.countOf('notes', 'buildNote'), 2);
    assert.equal(mock.recorder.countOf('storage', 'writeNote'), 2);
    assert.equal(controller.state.phase, 'completed');
    assert.equal(controller.state.results.length, 2);
    assert.equal(mock.recorder.countOf('storage', 'writeTags'), 0, '默认不写 Zotero 标签');
    assert.match(controller.state.results[0]?.tagPlan ?? '', /未启用写标签/);
  });

  it('材料超过用量上限时拒绝预览', async () => {
    const { controller, mock } = aiSetup({ limit: 5 });
    controller.setItems([{ item: fixtureItemRef({ itemKey: 'A1' }), material: fixtureMaterial() }]);
    await controller.previewMaterials();
    assert.equal(controller.state.phase, 'failed');
    assert.equal(mock.recorder.countOf('ai', 'previewMaterials'), 0);
    assert.match(controller.state.messages.at(-1)?.text ?? '', /超过用量上限/);
  });

  it('新词容器满时暂停整批', async () => {
    const { controller } = aiSetup({ topics: ['甲', '乙', '丙'], capacity: 2 });
    controller.setItems([
      { item: fixtureItemRef({ itemKey: 'A1' }), material: fixtureMaterial() },
      { item: fixtureItemRef({ itemKey: 'A2' }), material: fixtureMaterial() },
    ]);
    await controller.previewMaterials();
    controller.confirmSend();
    await controller.run();
    assert.equal(controller.state.newTerms.terms.length, 2);
    assert.equal(controller.state.newTerms.full, true);
    assert.equal(controller.state.results.length, 1, '第二篇在暂停前未处理');
    assert.match(controller.state.messages.at(-1)?.text ?? '', /新词容器已满/);
  });

  it('开启写标签后使用 pe/ 命名空间', async () => {
    const { controller, mock } = aiSetup({ topics: ['遥感'], writeTags: true });
    controller.setItems([{ item: fixtureItemRef({ itemKey: 'A1' }), material: fixtureMaterial() }]);
    await controller.previewMaterials();
    controller.confirmSend();
    await controller.run();
    assert.equal(mock.recorder.countOf('storage', 'writeTags'), 1);
    const call = mock.recorder.calls.find((entry) => entry.service === 'storage' && entry.method === 'writeTags');
    assert.deepEqual(call?.args[1], ['pe/遥感']);
    assert.match(controller.state.results[0]?.tagPlan ?? '', /将写入 1 个标签：pe\/遥感/);
  });
});

describe('推荐窗口：请求构造与状态标注', () => {
  const collection = { libraryId: 1, collectionKey: 'COLL1' };
  const seeds = [fixtureItemRef({ itemKey: 'S1' }), fixtureItemRef({ itemKey: 'S2' })];

  function recommendation(patch: Partial<Recommendation> & { title: string; itemKey?: string }): Recommendation {
    const { title, itemKey, ...rest } = patch;
    const work = createWorkIdentity({
      item: itemKey ? fixtureItemRef({ itemKey }) : null,
      doi: `10.1/${title}`,
      title,
      year: 2025,
      journal: createJournalIdentity({ issn: '1234-5678', title: '示例期刊' }),
      matchedBy: itemKey ? ['zotero_item'] : ['doi'],
      matchConfidence: 1,
    });
    return {
      work,
      rank: 1,
      reasons: [{ kind: 'cited_by_collection_item', count: 2, relatedItemKeys: ['S1'], direction: 'citations' }],
      scoreParts: [],
      totalScore: 0.5,
      algorithmVersion: 'test-1',
      missingData: ['无学科指标'],
      statusFlags: itemKey ? ['in_other_collection'] : [],
      coverageNotes: ['引用来源部分覆盖'],
      ...rest,
    };
  }

  function recommendSetup(results: Recommendation[]) {
    const mock = createMockServices({
      recommendations: {
        recommend: async () => succeeded(results, provenance),
      },
    });
    const preferences = createMemoryPreferenceStore({ batchSize: 2 });
    let request: unknown = null;
    const original = mock.services.recommendations.recommend;
    mock.services.recommendations.recommend = async (req, ctx) => {
      request = req;
      return original(req, ctx);
    };
    const controller = createRecommendController({
      services: mock.services,
      preferences,
      now: () => FIXTURE_TIME,
      initialCollection: collection,
      initialSeeds: seeds,
      createContext: (jobId, signal, onProgress) =>
        createMockJobContext({ jobId, signal, reportProgress: onProgress }),
    });
    return { controller, mock, preferences, request: () => request as { seedItems: unknown; excludeItems: unknown } };
  }

  it('只排除选中的种子，而不是整个收藏夹', () => {
    const request = buildRecommendationRequest({ collection, includeSubcollections: true, seeds });
    assert.equal(request.mode, 'not_in_collection');
    assert.deepEqual(request.seedItems, seeds);
    assert.deepEqual(request.excludeItems, seeds);
    assert.equal(request.includeSubcollections, true);
    assert.equal(request.budget.depth, 1);
  });

  it('候选状态分为已在收藏夹 / 在文库 / 不在文库', () => {
    const inLibrary = createWorkIdentity({ item: fixtureItemRef({ itemKey: 'L1' }), title: '在库' });
    const inCollection = createWorkIdentity({ item: fixtureItemRef({ itemKey: 'C1' }), title: '已收录' });
    const external = createWorkIdentity({ item: null, title: '外部' });
    assert.equal(classifyCandidate(inLibrary), 'in_library_elsewhere');
    assert.equal(classifyCandidate(inCollection, new Set([itemKeyOf(fixtureItemRef({ itemKey: 'C1' }))])), 'in_current_collection');
    assert.equal(classifyCandidate(external), 'not_in_library');
  });

  it('一次一批显示，可加载下一批并标注缺失数据', async () => {
    const results = [
      recommendation({ title: '候选一', itemKey: 'X1' }),
      recommendation({ title: '候选二' }),
      recommendation({ title: '候选三', itemKey: 'X3' }),
    ];
    const { controller, request } = recommendSetup(results);
    await controller.run();
    const sent = request();
    assert.deepEqual(sent.seedItems, seeds);
    assert.deepEqual(sent.excludeItems, seeds);
    assert.equal(controller.state.visibleCount, 2, '默认每批 5，这里偏好设为 2');
    assert.equal(controller.state.candidates.length, 3);
    const statuses = controller.state.candidates.map((candidate) => candidate.status);
    assert.deepEqual(statuses, ['in_library_elsewhere', 'not_in_library', 'in_library_elsewhere']);
    assert.ok(controller.state.candidates[0]?.reasons.some((reason) => reason.includes('被收藏夹内')));
    controller.nextBatch();
    assert.equal(controller.state.visibleCount, 3);
  });

  it('导入按状态选择已有条目加入或新建条目', async () => {
    const results = [recommendation({ title: '候选一', itemKey: 'X1' }), recommendation({ title: '候选二' })];
    const { controller, mock } = recommendSetup(results);
    await controller.run();
    const existing = controller.state.candidates[0];
    const external = controller.state.candidates[1];
    assert.ok(existing && external);
    assert.match(controller.planImport(existing.key) ?? '', /已有条目加入当前收藏夹/);
    assert.match(controller.planImport(external.key) ?? '', /新建条目/);
    await controller.importCandidate(existing.key);
    assert.equal(mock.recorder.countOf('storage', 'addExistingItemToCollection'), 1);
    await controller.importCandidate(external.key);
    assert.equal(mock.recorder.countOf('storage', 'addItemFromIdentity'), 1);
    assert.deepEqual(controller.state.importedKeys.sort(), [existing.key, external.key].sort());
  });
});

describe('AI 窗口：只补空缺', () => {
  it('没有勾选框，全部条目默认参与', () => {
    const { controller } = aiSetup();
    controller.setItems([
      { item: fixtureItemRef({ itemKey: 'FULL' }), material: fixtureMaterial(), hasNote: true, keywords: ['甲'] },
      { item: fixtureItemRef({ itemKey: 'EMPTY' }), material: fixtureMaterial() },
      { item: fixtureItemRef({ itemKey: 'NOTEONLY' }), material: fixtureMaterial(), hasNote: true },
    ]);
    const selected = controller.state.items.map((entry) => [itemKeyOf(entry.item).split('/')[1], entry.selected]);
    assert.deepEqual(selected, [
      ['FULL', true],
      ['EMPTY', true],
      ['NOTEONLY', true],
    ]);
    // 是否需要补仍然逐条判断，供执行时跳过已齐备的条目。
    assert.deepEqual(
      controller.state.items.map((entry) => [itemKeyOf(entry.item).split('/')[1], entry.needsNote, entry.needsKeywords]),
      [
        ['FULL', false, false],
        ['EMPTY', true, true],
        ['NOTEONLY', false, true],
      ],
    );
  });

  it('只生成缺少的部分，已有简记不覆盖', async () => {
    const { controller, mock } = aiSetup();
    controller.setItems([
      { item: fixtureItemRef({ itemKey: 'N1' }), material: fixtureMaterial(), hasNote: true },
    ]);
    await controller.previewMaterials();
    controller.confirmSend();
    await controller.run();
    assert.equal(mock.recorder.countOf('notes', 'buildNote'), 0, '已有简记不再生成');
    assert.equal(mock.recorder.countOf('keywords', 'buildIndex'), 1, '缺标签仍要生成');
    assert.equal(mock.recorder.countOf('storage', 'writeNote'), 0);
  });

  it('简记与标签都齐全时不发起任何生成', async () => {
    const { controller, mock } = aiSetup();
    const item = fixtureItemRef({ itemKey: 'N2' });
    controller.setItems([{ item, material: fixtureMaterial(), hasNote: true, keywords: ['甲'] }]);
    await controller.previewMaterials();
    controller.confirmSend();
    await controller.run();
    assert.equal(mock.recorder.countOf('notes', 'buildNote'), 0);
    assert.equal(mock.recorder.countOf('keywords', 'buildIndex'), 0);
    assert.match(controller.state.messages.at(-1)?.text ?? '', /都已存在/);
  });
});

