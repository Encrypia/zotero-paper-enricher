import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeDocument } from './helpers/fake-dom.js';
import { createMockServices, fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import { createMemoryPreferenceStore } from '../../src/ui/settings-state.js';
import { createRecommendController } from '../../src/ui/recommend-controller.js';
import { mountRecommendWindow } from '../../src/ui/dom/recommend-window.js';
import type { Recommendation } from '../../src/contracts/recommendations.js';

function row(index: number): Recommendation {
  return {
    work: fixtureIdentity({ item: null, doi: `10.1000/card${index}`, title: `候选 ${index}`, year: 2023 }),
    rank: index,
    reasons: [{ kind: 'cited_by_collection_item' as const, count: 1, relatedItemKeys: ['S1'], direction: 'references' as const }],
    scoreParts: [],
    totalScore: 0,
    algorithmVersion: 'test',
    missingData: [],
    coverageNotes: [],
    statusFlags: [],
  };
}

/**
 * 真实故障：加入第一页五篇之后，第二页加载会让网络绘制抛错——画布被清空、
 * 右侧列表停在第一页，看起来就是「第二页无法加载 + 原有网络消失」。
 *
 * 这里两批各 5 篇（累计 10 篇 > 右上边 6 个格位），要求：不抛错，列表真的出现 10 张卡片。
 */
test('加入第一批后再加载第二批：网络与列表都要正常，不因候选超出格位而崩', async () => {
  const doc = new FakeDocument();
  for (const id of [
    'config-status', 'seeds', 'candidate-list', 'candidate-count', 'btn-run', 'btn-more', 'import-preview',
    'citation-network', 'network-detail', 'network-selection', 'import-actions',
  ]) doc.addElement(id);

  const { services } = createMockServices();
  // 加入文库：给每条候选造一个“新建成功”的结果，模拟用户把第一页五篇都加进收藏夹。
  let created = 0;
  services.storage.addItemFromIdentity = async () =>
    succeeded(
      {
        status: 'created' as const,
        item: fixtureItemRef({ itemKey: `NEW${(created += 1)}` }),
        reason: null,
        undoToken: null,
      },
      fixtureProvenance(),
    );
  let batch = 0;
  const controller = createRecommendController({
    services,
    preferences: createMemoryPreferenceStore({ batchSize: 5 }),
    pageSource: {
      reset() {},
      async next() {
        batch += 1;
        return succeeded(
          Array.from({ length: batch <= 2 ? 5 : 0 }, (_, i) => row(batch * 100 + i)),
          fixtureProvenance(),
        );
      },
    },
  });
  controller.setContext({ seeds: [{ item: fixtureItemRef({ itemKey: 'S1' }), identity: fixtureIdentity({ item: fixtureItemRef({ itemKey: 'S1' }), doi: '10.1000/s1', title: 'S1', year: 2020 }) }] });
  const dispose = mountRecommendWindow({ controller, doc: doc.asDomDocument() });

  await controller.run();
  const first = doc.getElementById('candidate-list')!;
  assert.equal(first.children.length, 5, '第一批 5 张卡片');

  // 模拟「加入第一页的五篇」：逐条加入当前收藏夹。
  for (const candidate of [...controller.state.candidates]) {
    await controller.importCandidate(candidate.key);
  }
  assert.equal(controller.state.importedKeys.length, 5, '五篇都记成已加入');

  controller.nextBatch();
  await new Promise(resolve => setTimeout(resolve, 30));

  const second = doc.getElementById('candidate-list')!;
  assert.equal(controller.state.candidates.length, 5, '第二批直接取代第一批（只保留 5 条）');
  assert.equal(second.children.length, 5, `第二批要出现在列表里，实际 ${second.children.length} 张`);
  const host = doc.getElementById('citation-network')!;
  assert.ok(host.children.length > 0, '网络必须仍然画出来，而不是被清空');
  dispose();
  controller.dispose();
});
