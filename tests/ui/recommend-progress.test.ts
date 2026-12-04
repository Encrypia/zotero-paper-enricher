import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeDocument } from './helpers/fake-dom.js';
import { createMockServices, fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { succeeded } from '../../src/contracts/results.js';
import { createMemoryPreferenceStore } from '../../src/ui/settings-state.js';
import { createRecommendController } from '../../src/ui/recommend-controller.js';
import { mountRecommendWindow } from '../../src/ui/dom/recommend-window.js';
import type { JobContext } from '../../src/contracts/jobs.js';

function mountDoc(): FakeDocument {
  const doc = new FakeDocument();
  for (const id of [
    'candidate-list', 'btn-more', 'citation-network', 'network-detail', 'network-selection', 'import-actions',
    'recommend-progress-wrap', 'recommend-progress', 'recommend-progress-text',
  ]) doc.addElement(id);
  return doc;
}

test('进度条在推荐按钮下方：一行进度条 + 阶段说明（x/总数）', async () => {
  const doc = mountDoc();
  const { services } = createMockServices();
  const gateRef: { release?: () => void } = {};
  const gate = new Promise<void>((resolve) => { gateRef.release = resolve; });
  services.recommendations.recommend = async (_request, ctx: JobContext) => {
    ctx.reportProgress({ phaseLabel: '扫描选中文献引用关系', total: 2, completed: 1 });
    await gate;
    return succeeded([], fixtureProvenance());
  };
  const controller = createRecommendController({ services, preferences: createMemoryPreferenceStore({ batchSize: 5 }) });
  controller.setContext({
    seeds: [
      { item: fixtureItemRef({ itemKey: 'S1' }), identity: fixtureIdentity({ item: fixtureItemRef({ itemKey: 'S1' }), doi: '10.1/s1', title: 'S1', year: 2020 }) },
      { item: fixtureItemRef({ itemKey: 'S2' }) },
    ],
  });
  const dispose = mountRecommendWindow({ controller, doc: doc.asDomDocument() });

  const running = controller.run();
  await new Promise((resolve) => setImmediate(resolve));
  const wrap = doc.getElementById('recommend-progress-wrap')!;
  const bar = doc.getElementById('recommend-progress')!;
  const text = doc.getElementById('recommend-progress-text')!;
  assert.equal(wrap.hidden, false, '运行时进度条可见');
  assert.equal(text.textContent, '扫描选中文献引用关系（1/2）');
  assert.equal(bar.getAttribute('max'), '2');
  assert.equal(bar.getAttribute('value'), '1');
  assert.equal(bar.getAttribute('hidden'), null);

  gateRef.release?.();
  await running;
  assert.equal(text.textContent, '扫描选中文献引用关系（1/2）', '结束后保留最后一次说明');
  assert.equal(wrap.getAttribute('hidden'), 'true', '结束后隐藏进度条');
  dispose();
  controller.dispose();
});

test('网络左上角显示「有效条目/选中条目」，信息不全时提示先补全', async () => {
  const doc = mountDoc();
  const { services } = createMockServices();
  services.recommendations.recommend = async () => succeeded([], fixtureProvenance());
  const controller = createRecommendController({ services, preferences: createMemoryPreferenceStore({ batchSize: 5 }) });
  controller.setContext({
    seeds: [
      { item: fixtureItemRef({ itemKey: 'OK' }), identity: fixtureIdentity({ item: fixtureItemRef({ itemKey: 'OK' }), doi: '10.1/ok', title: 'OK', year: 2020 }) },
      // 已解析但缺题名：算信息不全
      { item: fixtureItemRef({ itemKey: 'BAD' }), identity: fixtureIdentity({ item: fixtureItemRef({ itemKey: 'BAD' }), doi: null, title: null, year: null }) },
    ],
  });
  const dispose = mountRecommendWindow({ controller, doc: doc.asDomDocument() });
  await controller.run();
  const badge = doc.getElementById('citation-network')!.findAll((node) => node.className === 'network-stats')[0];
  assert.ok(badge, '网络左上角应显示有效条目数');
  assert.equal(badge!.textContent, '有效条目 1/2');
  assert.match(badge!.getAttribute('title') ?? '', /条目信息不全/);
  assert.match(badge!.getAttribute('title') ?? '', /条目信息补全/);
  dispose();
  controller.dispose();
});
