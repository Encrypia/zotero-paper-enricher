import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import { createJournalIdentity, createWorkIdentity } from '../../src/contracts/identity.js';
import { join } from 'node:path';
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
import {
  AI_PHASE_LIFECYCLE,
  aiLifecycleSnapshot,
  createAiController,
  type AiPhase,
} from '../../src/ui/ai-controller.js';
import {
  buildRecommendationRequest,
  classifyCandidate,
  createRecommendController,
  RECOMMEND_PHASE_LIFECYCLE,
  recommendLifecycleSnapshot,
  type RecommendPhase,
} from '../../src/ui/recommend-controller.js';
import { LIFECYCLE_PHASES } from '../../src/contracts/state.js';
import { createMemoryPreferenceStore } from '../../src/ui/settings-state.js';
import { itemKeyOf } from '../../src/ui/types.js';
import { mountAiWindow } from '../../src/ui/dom/ai-window.js';
import { FakeDocument } from './helpers/fake-dom.js';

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

function aiSetup(options: { limit?: number | null } = {}) {
  const mock = createMockServices({
    notes: {
      buildNote: async () => succeeded(aiNote(), provenance),
    },
  });
  const preferences = createMemoryPreferenceStore({
    usageLimitCharacters: options.limit ?? 100_000,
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
  it('列表仅展示一句话简记；非期刊论文不读取全文也不生成', async () => {
    const { controller, mock } = aiSetup();
    mock.services.notes.buildNote = async () => succeeded({ ...aiNote(), problem: '不应显示的问题描述', readingValue: '不应显示的阅读价值' }, provenance);
    controller.setItems([
      { item: fixtureItemRef(), material: fixtureMaterial() },
      { item: fixtureItemRef({ itemKey: 'THESIS' }), material: fixtureMaterial(), unsupportedReason: '不支持非期刊论文' },
    ]);
    await controller.startSummary();
    assert.equal(controller.state.results.length, 1);
    assert.equal(controller.state.items[0]!.noteFull, '一句话简记');
    assert.equal(controller.state.items[1]!.selected, false);
  });

  it('一键总结默认只使用摘要，并逐条更新已有简记状态', async () => {
    const { controller, mock } = aiSetup();
    const material = fixtureMaterial({ locatedText: {
      fragments: [{ fragmentId: 'pdf-1', text: 'Synthetic PDF text', locator: { kind: 'fragment', page: null, section: null, fragmentId: 'pdf-1', field: null, charStart: 0, charEnd: 18 } }],
      characterCount: 18, pageCount: 1, ocrRequired: false, provenance,
    } });
    const used: Array<{ fulltext: boolean; allowed: boolean }> = [];
    mock.services.notes.buildNote = async (input, _ctx, options) => {
      used.push({ fulltext: input.hasFulltext, allowed: options?.useFulltext === true });
      return succeeded(aiNote(), provenance);
    };
    controller.setItems(['A1', 'A2'].map(itemKey => ({ item: fixtureItemRef({ itemKey }), material })));
    await controller.startSummary();
    assert.deepEqual(used, [{ fulltext: false, allowed: false }, { fulltext: false, allowed: false }]);
    assert.equal(controller.state.progress.completed, 2);
    assert.ok(controller.state.items.every(item => item.hasNote && !item.needsNote));
    assert.equal(controller.state.items[0]?.noteSnippet, '一句话简记');
    await controller.startSummary();
    assert.equal(used.length, 2, '再次开始不得覆盖已有简记');
  });

  it('勾选全文才延迟载入 PDF 并显式传递全文选项', async () => {
    const mock = createMockServices();
    let reads = 0;
    let allowed = false;
    const text = { fragments: [{ fragmentId: 'f1', text: 'PDF material', locator: { kind: 'fragment' as const, page: null, section: null, fragmentId: 'f1', field: null, charStart: 0, charEnd: 12 } }], characterCount: 12, pageCount: 1, ocrRequired: false, provenance };
    mock.services.notes.buildNote = async (material, _ctx, options) => { allowed = options?.useFulltext === true && material.hasFulltext; return succeeded(aiNote(), provenance); };
    const controller = createAiController({ services: mock.services, preferences: createMemoryPreferenceStore(), loadMaterial: async () => { reads++; return fixtureMaterial({ locatedText: text }); } });
    controller.setItems([{ item: fixtureItemRef(), material: fixtureMaterial() }]);
    assert.equal(reads, 0);
    await controller.startSummary(true);
    assert.equal(reads, 1);
    assert.equal(allowed, true);
  });

  it('默认摘要模式不把仅有 PDF 的文献偷偷发送；一键操作仍遵守预算', async () => {
    const { controller, mock } = aiSetup({ limit: 5 });
    controller.setItems([{ item: fixtureItemRef(), material: fixtureMaterial() }]);
    await controller.startSummary();
    assert.equal(controller.state.phase, 'failed');
    assert.equal(mock.recorder.countOf('notes', 'buildNote'), 0);
    const empty = aiSetup();
    empty.controller.setItems([{ item: fixtureItemRef(), material: fixtureMaterial({ abstractText: null }) }]);
    await empty.controller.startSummary();
    assert.equal(empty.controller.state.phase, 'failed');
    assert.equal(empty.mock.recorder.countOf('notes', 'buildNote'), 0);
  });

  it('准备全文时能停止；连点开始不会重复载入或发起总结', async () => {
    const mock = createMockServices();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    const controller = createAiController({ services: mock.services, preferences: createMemoryPreferenceStore(), loadMaterial: async () => { reads++; await gate; return fixtureMaterial(); } });
    controller.setItems([{ item: fixtureItemRef(), material: fixtureMaterial() }]);
    const pending = controller.startSummary(true);
    await controller.startSummary(true);
    assert.equal(reads, 1);
    controller.cancel();
    release();
    await pending;
    assert.equal(controller.state.phase, 'cancelled');
    assert.equal(mock.recorder.countOf('notes', 'buildNote'), 0);
  });

  it('窗口无需预览或确认控件，点击开始直接逐条执行', async () => {
    const { controller, mock } = aiSetup();
    const doc = new FakeDocument();
    for (const id of ['config-status', 'items', 'new-terms', 'progress', 'progress-meter', 'btn-run', 'btn-cancel', 'container-capacity', 'btn-clear-terms', 'use-fulltext']) doc.addElement(id);
    const dispose = mountAiWindow({ controller, doc: doc.asDomDocument(), items: [{ item: fixtureItemRef(), material: fixtureMaterial() }] });
    assert.equal(doc.getElementById('btn-run')!.disabled, false);
    const rows=doc.getElementById('items')!.children;
    rows[0]!.fire('click');assert.equal(rows[1]!.hidden,false);
    rows[0]!.fire('click');assert.equal(rows[1]!.hidden,true);
    doc.getElementById('btn-run')!.fire('click');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(mock.recorder.countOf('notes', 'buildNote'), 1);
    assert.equal(controller.state.phase, 'completed');
    assert.equal(doc.getElementById('progress-meter')!.getAttribute('value'), '1');
    assert.equal(doc.getElementById('progress-meter')!.getAttribute('max'), '1');
    assert.equal(doc.getElementById('config-status')!.hidden, true);
    dispose();
  });
  it('进度按本次要处理的篇数计，不会出现分子大于分母', async () => {
    // 4 条：两条已经是「已有简记 + 已有标签」，不在本次处理范围内（分母 2）。
    const { controller } = aiSetup();
    const doc = new FakeDocument();
    for (const id of ['config-status', 'items', 'new-terms', 'progress', 'progress-meter', 'btn-run', 'btn-cancel', 'container-capacity', 'btn-clear-terms', 'use-fulltext', 'progress-log']) doc.addElement(id);
    const waiting = () => new Promise(resolve => setTimeout(resolve, 5));
    const dispose = mountAiWindow({
      controller,
      doc: doc.asDomDocument(),
      items: [
        { item: fixtureItemRef({ itemKey: 'DONE1' }), material: fixtureMaterial(), hasNote: true },
        { item: fixtureItemRef({ itemKey: 'DONE2' }), material: fixtureMaterial(), hasNote: true },
        { item: fixtureItemRef({ itemKey: 'TODO1' }), material: fixtureMaterial() },
        { item: fixtureItemRef({ itemKey: 'TODO2' }), material: fixtureMaterial() },
      ],
    });
    const seen: string[] = [];
    const stop = controller.subscribe(() => {
      const text = doc.getElementById('progress')!.textContent ?? '';
      if (/第 \d+\/\d+ 篇/.test(text)) seen.push(text);
    });
    await controller.startSummary(false);
    await waiting();
    stop();
    const total = controller.state.progress.total;
    assert.equal(total, 2, '分母只算本次要处理的篇数');
    assert.ok(seen.length, '运行中应显示「第 x/y 篇」');
    for (const text of seen) {
      const [, current, sum] = /第 (\d+)\/(\d+) 篇/.exec(text)!;
      assert.equal(Number(sum), total);
      assert.ok(Number(current) >= 1 && Number(current) <= total, `${text} 的分子必须落在 1..${total}`);
    }
    assert.deepEqual([...new Set(seen)].sort(), [`第 1/${total} 篇`, `第 2/${total} 篇`].sort());
    dispose();
  });

  it('进度条与当前条目标题同处一行（独立的 progress-row）', () => {
    const { controller } = aiSetup();
    controller.setItems([{ item: fixtureItemRef(), material: fixtureMaterial() }]);
    const xhtml = readFileSync(join(process.cwd(), 'src', 'ui', 'content', 'ai.xhtml'), 'utf8');
    const row = /<div class="progress-row">([\s\S]*?)<\/div>/.exec(xhtml)?.[1] ?? '';
    assert.match(row, /id="progress-meter"/, '进度条在 progress-row 里');
    assert.match(row, /id="progress"/, '进度文字在 progress-row 里');
    assert.match(row, /id="progress-log"/, '当前条目标题与它们同一行');
    const toolbar = /<div class="toolbar">([\s\S]*?)<\/div>/.exec(xhtml)?.[1] ?? '';
    assert.equal(/id="progress-meter"/.test(toolbar), false, '进度条不再留在工具栏那一行');
  });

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
  });

  it('材料超过用量上限时拒绝预览', async () => {
    const { controller, mock } = aiSetup({ limit: 5 });
    controller.setItems([{ item: fixtureItemRef({ itemKey: 'A1' }), material: fixtureMaterial() }]);
    await controller.previewMaterials();
    assert.equal(controller.state.phase, 'failed');
    assert.equal(mock.recorder.countOf('ai', 'previewMaterials'), 0);
    assert.match(controller.state.messages.at(-1)?.text ?? '', /超过用量上限/);
  });

  it('合计超过上限但单篇不超时照常预览：AI 总结逐篇单独发送', async () => {
    const material = fixtureMaterial();
    const perPaper = (material.abstractText?.length ?? 0) + (material.identity.title?.length ?? 0) + '论文标题：\n\n'.length;
    // 三篇合计是单篇的三倍：按旧逻辑（合计比上限）必然被拦。
    const { controller, mock } = aiSetup({ limit: perPaper * 2 });
    controller.setItems([
      { item: fixtureItemRef({ itemKey: 'A1' }), material },
      { item: fixtureItemRef({ itemKey: 'A2' }), material },
      { item: fixtureItemRef({ itemKey: 'A3' }), material },
    ]);
    await controller.previewMaterials();
    assert.equal(controller.state.phase, 'ready', '合计超限不应拦截逐篇发送');
    assert.equal(mock.recorder.countOf('ai', 'previewMaterials'), 1);
    assert.equal(controller.state.usage.inputCharacters, perPaper, '用量按单篇记，不是合计');
    const message = controller.state.messages.at(-1)?.text ?? '';
    assert.match(message, /3 篇，逐篇单独发送/);
    assert.match(message, new RegExp(`单篇最多 ${perPaper} 字符`));
    assert.match(message, new RegExp(`合计 ${perPaper * 3} 字符`));
  });

  it('单篇超过上限时指出是哪一篇，并说明逐篇发送', async () => {
    const material = fixtureMaterial();
    const perPaper = (material.abstractText?.length ?? 0) + (material.identity.title?.length ?? 0) + '论文标题：\n\n'.length;
    const { controller } = aiSetup({ limit: perPaper - 1 });
    controller.setItems([
      { item: fixtureItemRef({ itemKey: 'A1' }), material },
      { item: fixtureItemRef({ itemKey: 'A2' }), material },
    ]);
    await controller.previewMaterials();
    assert.equal(controller.state.phase, 'failed');
    const message = controller.state.messages.at(-1)?.text ?? '';
    assert.match(message, /单篇材料/);
    assert.match(message, /逐篇发送/);
  });

describe('AI 窗口：终态与确认作废', () => {
  it('生成结束后作废预览与确认，避免下一次无预览直接发送', async () => {
    const { controller, mock } = aiSetup();
    controller.setItems([{ item: fixtureItemRef(), material: fixtureMaterial() }]);
    await controller.startSummary();
    assert.equal(controller.state.phase, 'completed');
    assert.equal(controller.state.preview, null);
    assert.equal(controller.state.confirmedAt, null);

    const calls = mock.recorder.countOf('notes', 'buildNote');
    await controller.run();
    assert.equal(mock.recorder.countOf('notes', 'buildNote'), calls, '没有预览/确认时 run 不应发送');
  });

  it('全部已有简记时是完成，不是失败', async () => {
    const { controller } = aiSetup();
    controller.setItems([{ item: fixtureItemRef(), material: fixtureMaterial(), hasNote: true }]);
    await controller.startSummary();
    assert.equal(controller.state.phase, 'completed');
    assert.match(controller.state.messages.at(-1)?.text ?? '', /没有需要生成/);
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
    assert.ok(controller.state.candidates[0]?.reasons.includes('引用了2篇选中文献'));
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
    // 加入成功后必须立刻改判状态，否则右侧一直显示“不在文库”。
    const imported = controller.state.candidates[1];
    assert.equal(imported?.status, 'in_current_collection', '默认加入当前收藏夹后即为“已在当前收藏夹”');
    assert.equal(imported?.work.item?.itemKey, 'MOCK0001');
  });

  it('取消后服务不响应时不永久卡在运行中，超时恢复为失败', async () => {
    const mock = createMockServices();
    const controller = createRecommendController({
      services: mock.services,
      preferences: createMemoryPreferenceStore({ batchSize: 2 }),
      now: () => FIXTURE_TIME,
      initialCollection: collection,
      initialSeeds: seeds,
      cancelWatchdogMs: 20,
      pageSource: { reset: () => undefined, next: () => new Promise<never>(() => undefined) },
      createContext: (jobId, signal, onProgress) =>
        createMockJobContext({ jobId, signal, reportProgress: onProgress }),
    });
    const pending = controller.run();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(controller.state.phase, 'running');

    controller.cancel();
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(controller.state.phase, 'failed');
    assert.match(controller.state.messages.at(-1)?.text ?? '', /停止超时/);

    controller.dispose();
    void pending;
  });

  it('在文献库中打开也能加入文献库；也可指定任意收藏夹', async () => {
    const results = [recommendation({ title: '候选一', itemKey: 'X1' }), recommendation({ title: '候选二' })];
    const mock = createMockServices({ recommendations: { recommend: async () => succeeded(results, provenance) } });
    const controller = createRecommendController({
      services: mock.services,
      preferences: createMemoryPreferenceStore({ batchSize: 2 }),
      now: () => FIXTURE_TIME,
      // 从文献库打开：没有目标收藏夹（collection 为 null）。
      initialCollection: null,
      initialSeeds: seeds,
      libraryId: 1,
      createContext: (jobId, signal, onProgress) => createMockJobContext({ jobId, signal, reportProgress: onProgress }),
    });
    await controller.run();
    const [existing, external] = controller.state.candidates;
    assert.ok(existing && external);
    // 1) 默认：只加入文献库（目标为 null）。
    await controller.importCandidate(external.key);
    assert.equal(mock.recorder.countOf('storage', 'addItemFromIdentity'), 1);
    const callArgs = (method: string): unknown[] | undefined => mock.recorder.calls.find(call => call.service === 'storage' && call.method === method)?.args;
    const firstCall = callArgs('addItemFromIdentity');
    assert.equal(firstCall?.[1], null, '没选收藏夹时目标为 null');
    // 2) 指定收藏夹：带上 collectionKey 再导入一次。
    const another = recommendation({ title: '候选三' });
    mock.services.recommendations.recommend = async () => succeeded([another], provenance);
    controller.setContext({ seeds: seeds.map(item => ({ item })) });
    await controller.run();
    const third = controller.state.candidates[0];
    assert.ok(third);
    await controller.importCandidate(third.key, { collectionId: 'COLL0001' });
    const withCollection = mock.recorder.calls.filter(call => call.service === 'storage' && call.method === 'addItemFromIdentity').at(-1)?.args;
    assert.deepEqual(withCollection?.[1], { libraryId: 1, collectionKey: 'COLL0001' });

    // 3) 换到另一个文献库：目标为 null，并把库 ID 传给 storage。
    const other = recommendation({ title: '候选四' });
    mock.services.recommendations.recommend = async () => succeeded([other], provenance);
    controller.setContext({ seeds: seeds.map(item => ({ item })) });
    await controller.run();
    const fourth = controller.state.candidates[0];
    assert.ok(fourth);
    await controller.importCandidate(fourth.key, { libraryId: 2, collectionId: null });
    const crossLibrary = mock.recorder.calls.filter(call => call.service === 'storage' && call.method === 'addItemFromIdentity').at(-1)?.args;
    assert.equal(crossLibrary?.[1], null, '另一个文献库不带收藏夹');
    assert.deepEqual(crossLibrary?.[3], { libraryId: 2 }, '目标文库传给 storage');
  });
});

describe('AI 窗口：只补空缺', () => {
  it('没有勾选框，全部条目默认参与', () => {
    const { controller } = aiSetup();
    controller.setItems([
      { item: fixtureItemRef({ itemKey: 'FULL' }), material: fixtureMaterial(), hasNote: true },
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
      controller.state.items.map((entry) => [itemKeyOf(entry.item).split('/')[1], entry.needsNote]),
      [
        ['FULL', false],
        ['EMPTY', true],
        ['NOTEONLY', false],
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
    assert.equal(mock.recorder.countOf('storage', 'writeNote'), 0);
  });


});
});

describe('AI/推荐窗口相位并入 canonical 词汇', () => {
  it('AI 相位映射完整；ready 是“等待确认”的可继续暂停', async () => {
    for (const phase of Object.keys(AI_PHASE_LIFECYCLE) as AiPhase[]) {
      assert.ok((LIFECYCLE_PHASES as readonly string[]).includes(AI_PHASE_LIFECYCLE[phase]), `${phase} 必须映射到 canonical 相位`);
    }

    const { controller } = aiSetup();
    controller.setItems([{ item: fixtureItemRef(), material: fixtureMaterial() }]);
    await controller.previewMaterials();
    assert.equal(controller.state.phase, 'ready');
    const ready = aiLifecycleSnapshot(controller.state, FIXTURE_TIME);
    assert.equal(ready.state, 'paused');
    assert.equal(ready.reason, 'awaiting_confirmation');
    assert.equal(ready.canResume, true);
    assert.equal(ready.outcome, null);

    await controller.startSummary();
    assert.equal(controller.state.phase, 'completed');
    const done = aiLifecycleSnapshot(controller.state, FIXTURE_TIME);
    assert.equal(done.state, 'done');
    assert.equal(done.outcome, 'success');
    assert.equal(done.canResume, false);
  });

  it('AI 失败/取消映射到 stopped，且不可自动继续', async () => {
    const failedSetup = aiSetup({ limit: 5 });
    failedSetup.controller.setItems([{ item: fixtureItemRef(), material: fixtureMaterial() }]);
    await failedSetup.controller.startSummary();
    assert.equal(failedSetup.controller.state.phase, 'failed');
    const failed = aiLifecycleSnapshot(failedSetup.controller.state, FIXTURE_TIME);
    assert.equal(failed.state, 'stopped');
    assert.equal(failed.outcome, 'failed');
    assert.equal(failed.canResume, false);

    const cancelSetup = aiSetup();
    cancelSetup.controller.setItems([{ item: fixtureItemRef(), material: fixtureMaterial() }]);
    cancelSetup.controller.cancel();
    assert.equal(aiLifecycleSnapshot({ ...cancelSetup.controller.state, phase: 'cancelled' }, FIXTURE_TIME).reason, 'user_cancelled');
  });

  it('推荐相位映射完整；ready 表示本批完成', async () => {
    for (const phase of Object.keys(RECOMMEND_PHASE_LIFECYCLE) as RecommendPhase[]) {
      assert.ok((LIFECYCLE_PHASES as readonly string[]).includes(RECOMMEND_PHASE_LIFECYCLE[phase]), `${phase} 必须映射到 canonical 相位`);
    }
    const mock = createMockServices({
      recommendations: { recommend: async () => succeeded([], provenance) },
    });
    const controller = createRecommendController({
      services: mock.services,
      preferences: createMemoryPreferenceStore({ batchSize: 2 }),
      now: () => FIXTURE_TIME,
      initialSeeds: [fixtureItemRef()],
      createContext: (jobId, signal, onProgress) =>
        createMockJobContext({ jobId, signal, reportProgress: onProgress }),
    });
    await controller.run();
    assert.equal(controller.state.phase, 'ready');
    const ready = recommendLifecycleSnapshot(controller.state, FIXTURE_TIME);
    assert.equal(ready.state, 'done');
    assert.equal(ready.outcome, 'success');
    assert.equal(ready.reason, null);
    assert.equal(ready.machine, 'recommend-window');
  });
});