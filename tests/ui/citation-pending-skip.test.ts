import assert from 'node:assert/strict';
import test from 'node:test';
import { setup, seedItem } from '../modules/storage/helpers.js';
import { createCitationsService } from '../../src/modules/citations/service.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { createFieldSelection } from '../../src/ui/types.js';
import { createMockServices, fixtureItemRef } from '../../src/contracts/mocks/index.js';
import { createStubProvider, createFakeHttp, settingsStore, emptyPage } from '../modules/citations/helpers.js';
import { ProviderFailureError } from '../../src/core/failure.js';
import { citationError } from '../../src/modules/citations/errors.js';
import { citationGraphPending } from '../../src/contracts/citations.js';

/** 一个来源已抓完、另一个来源被限流；两篇都还带 +。 */
function twoItemsOneSourceDenied() {
  const fixture = setup({ items: [seedItem({ fields: { DOI: '10.1234/abc' } }), seedItem({ itemKey: 'ITEM0002', fields: { DOI: '10.9000/second' } })] });
  const refs = [fixtureItemRef({ itemKey: 'ITEM0001' }), fixtureItemRef({ itemKey: 'ITEM0002' })];
  const openalex = createStubProvider({ id: 'openalex', pages: () => ({ ...emptyPage(), exhausted: true, nextCursor: null, reportedCount: 0 }) });
  const semantic = createStubProvider({
    id: 'semantic_scholar',
    pages() { throw new ProviderFailureError(citationError('rate_limited', 'HTTP429', 'semantic_scholar', 429)); },
  });
  const settings = settingsStore([{ id: 'openalex' }, { id: 'semantic_scholar' }]);
  const { services } = createMockServices();
  services.storage = fixture.storage;
  services.identity = fixture.identity;
  services.settings.readModule = settings.readModule;
  services.citations = createCitationsService({
    storage: fixture.storage, settings, providers: [openalex, semantic],
    http: createFakeHttp(() => ({ body: {} })).client,
  });
  return { fixture, refs, services, semantic };
}

test('一个来源限流不应把另一方向/另一篇的引文补全整篇跳过', async () => {
  const { fixture, refs, services } = twoItemsOneSourceDenied();
  const controller = createScanController({
    services,
    initialScope: { mode: 'selected_items', items: refs, collection: null },
    initialFields: createFieldSelection({
      abstract: false, keywords: false, fulltext: false, metrics: false, affiliation: false,
      columns: { citing: true, referenced: false, referenceOrder: false },
    }),
    createContext: (jobId, signal, onProgress) => ({ ...fixture.ctx, jobId, signal, reportProgress: onProgress }),
  });
  await controller.refreshLocal();
  assert.equal(controller.state.rows[0]!.stored.citationPending?.citing, true, '第一篇带 +');
  assert.equal(controller.state.rows[1]!.stored.citationPending?.citing, true, '第二篇带 +');

  await controller.fillGaps();
  const summary = controller.state.summary!;
  const second = summary.items.find(item => item.item.itemKey === 'ITEM0002');
  assert.ok(second, '第二篇必须有结果，不能整篇消失');
  assert.ok(
    !second.writes.some(write => write.kind === 'citations' && write.status === 'skipped'),
    `第二篇的引文不能被记成跳过：${JSON.stringify(second.writes)}`,
  );
  controller.dispose();
});

test('两个来源都被停用时，后面的条目仍要各自尝试，而不是整轮静默跳过', async () => {
  const fixture = setup({ items: [seedItem({ fields: { DOI: '10.1234/abc' } }), seedItem({ itemKey: 'ITEM0002', fields: { DOI: '10.9000/second' } })] });
  const refs = [fixtureItemRef({ itemKey: 'ITEM0001' }), fixtureItemRef({ itemKey: 'ITEM0002' })];
  const deniedProvider = (id: 'openalex' | 'semantic_scholar', code: 'access_denied' | 'rate_limited') =>
    createStubProvider({
      id,
      pages() { throw new ProviderFailureError(citationError(code, 'HTTP' + (code === 'access_denied' ? '403' : '429'), id, code === 'access_denied' ? 403 : 429)); },
    });
  const settings = settingsStore([{ id: 'openalex' }, { id: 'semantic_scholar' }]);
  const { services } = createMockServices();
  services.storage = fixture.storage;
  services.identity = fixture.identity;
  services.settings.readModule = settings.readModule;
  services.citations = createCitationsService({
    storage: fixture.storage, settings,
    providers: [deniedProvider('openalex', 'access_denied'), deniedProvider('semantic_scholar', 'rate_limited')],
    http: createFakeHttp(() => ({ body: {} })).client,
  });
  const controller = createScanController({
    services,
    initialScope: { mode: 'selected_items', items: refs, collection: null },
    initialFields: createFieldSelection({
      abstract: false, keywords: false, fulltext: false, metrics: false, affiliation: false,
      columns: { citing: true, referenced: false, referenceOrder: false },
    }),
    createContext: (jobId, signal, onProgress) => ({ ...fixture.ctx, jobId, signal, reportProgress: onProgress }),
  });
  await controller.refreshLocal();
  await controller.fillGaps();
  const summary = controller.state.summary!;
  for (const key of ['ITEM0001', 'ITEM0002']) {
    const outcome = summary.items.find(item => item.item.itemKey === key);
    assert.ok(outcome, `${key} 必须有结果`);
    const citations = outcome.writes.filter(write => write.kind === 'citations');
    assert.equal(citations.length, 1, `${key} 必须真的走到引文这一步：${JSON.stringify(outcome.writes)}`);
    assert.notEqual(citations[0]!.status, 'skipped', `${key} 的引文不能记成跳过：${JSON.stringify(citations[0])}`);
  }
  // 第二篇仍未补齐，必须继续带 +，不能被当成已完成。
  assert.equal(controller.state.rows[1]!.stored.citationPending?.citing, true, '第二篇仍待续抓');
  controller.dispose();
});

test('带 + 的条目在来源被整轮停用后仍会重试，而不是永久算完成', async () => {
  const { fixture, refs, services } = twoItemsOneSourceDenied();
  const controller = createScanController({
    services,
    initialScope: { mode: 'selected_items', items: refs, collection: null },
    initialFields: createFieldSelection({
      abstract: false, keywords: false, fulltext: false, metrics: false, affiliation: false,
      columns: { citing: true, referenced: false, referenceOrder: false },
    }),
    createContext: (jobId, signal, onProgress) => ({ ...fixture.ctx, jobId, signal, reportProgress: onProgress }),
  });
  await controller.refreshLocal();
  await controller.fillGaps();
  const identity = (await fixture.identity.resolve(refs[1]!, fixture.ctx)).value!;
  const summary = (await fixture.storage.readCitationSummary!(identity, 'citations', fixture.ctx)).value!;
  assert.equal(
    citationGraphPending({ counts: summary.counts, coverage: summary.coverage, edges: [] }),
    true,
    '被本任务停用的来源没有游标，但仍属于“下次还能补”，不能当作已抓完',
  );
  controller.dispose();
});
