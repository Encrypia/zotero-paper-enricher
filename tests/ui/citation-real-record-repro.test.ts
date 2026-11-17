import assert from 'node:assert/strict';
import test from 'node:test';
import { setup, seedItem } from '../modules/storage/helpers.js';
import { createCitationsService } from '../../src/modules/citations/service.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { createFieldSelection } from '../../src/ui/types.js';
import { createMockServices, fixtureItemRef } from '../../src/contracts/mocks/index.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import { createStubProvider, createFakeHttp, settingsStore, emptyPage } from '../modules/citations/helpers.js';
import { ProviderFailureError } from '../../src/core/failure.js';
import { citationError } from '../../src/modules/citations/errors.js';

const DOI = '10.2528/pier04040901';

/**
 * 真实缓存形态（条目 5CBCZEQR）：
 * 被引 83 条，OpenAlex 已抓完，只剩 Semantic Scholar 没完成且处于限流等待；
 * 参考文献 29 条，两个来源都已抓完。
 */
async function fixtureWithRealRecord() {
  const fixture = setup({ items: [seedItem({ itemKey: 'CITER001', fields: { DOI } })] });
  const ref = fixtureItemRef({ itemKey: 'CITER001' });
  const identity = (await fixture.identity.resolve(ref, fixture.ctx)).value!;
  const now = fixture.ctx.now();
  await fixture.storage.writeCitationGraph(
    {
      identity,
      direction: 'citations',
      edges: [],
      counts: [{ provider: 'openalex', count: 83, fetchedAt: now }],
      coverage: [
        { provider: 'openalex', cursor: null, fetched: 83, exhausted: true, truncatedReason: null },
        {
          provider: 'semantic_scholar',
          cursor: null,
          fetched: 0,
          exhausted: false,
          truncatedReason: '来源处于限流等待，保留断点',
        },
      ],
      schemaVersion: CONTRACTS_VERSION,
    },
    fixture.ctx,
  );
  await fixture.storage.writeCitationGraph(
    {
      identity,
      direction: 'references',
      edges: [],
      counts: [{ provider: 'openalex', count: 29, fetchedAt: now }],
      coverage: [
        { provider: 'openalex', cursor: null, fetched: 30, exhausted: true, truncatedReason: null },
        { provider: 'crossref', cursor: null, fetched: 15, exhausted: true, truncatedReason: null },
      ],
      schemaVersion: CONTRACTS_VERSION,
    },
    fixture.ctx,
  );
  return { fixture, ref };
}

function controllerFor(fixture: Awaited<ReturnType<typeof fixtureWithRealRecord>>['fixture'], ref: Parameters<typeof fixtureItemRef>[0] & object) {
  const openalex = createStubProvider({
    id: 'openalex',
    pages: () => ({ ...emptyPage(), exhausted: true, nextCursor: null, reportedCount: 83 }),
  });
  const semantic = createStubProvider({
    id: 'semantic_scholar',
    pages() {
      throw new ProviderFailureError(citationError('rate_limited', 'HTTP429', 'semantic_scholar', 429));
    },
  });
  const settings = settingsStore([{ id: 'openalex' }, { id: 'semantic_scholar' }]);
  const { services } = createMockServices();
  services.storage = fixture.storage;
  services.identity = fixture.identity;
  services.settings.readModule = settings.readModule;
  services.citations = createCitationsService({
    storage: fixture.storage,
    settings,
    providers: [openalex, semantic],
    http: createFakeHttp(() => ({ body: {} })).client,
  });
  const controller = createScanController({
    services,
    initialScope: { mode: 'selected_items', items: [ref as never], collection: null },
    initialFields: createFieldSelection({
      abstract: true,
      keywords: true,
      fulltext: false,
      citations: true,
      metrics: true,
      affiliation: true,
      columns: {
        abstract: true,
        keywords: true,
        fulltext: false,
        citing: true,
        referenced: true,
        referenceOrder: false,
        top: true,
        country: true,
        institution: true,
        journalName: true,
        quartile: true,
        impactFactor: true,
      },
    }),
    createContext: (jobId, signal, onProgress) => ({ ...fixture.ctx, jobId, signal, reportProgress: onProgress }),
  });
  return controller;
}

test('被引 83+ 只剩 Semantic Scholar 限流的条目：补全仍会真的尝试，不被直接跳过', async () => {
  const { fixture, ref } = await fixtureWithRealRecord();
  const controller = controllerFor(fixture, ref);
  await controller.refreshLocal();
  const row = controller.state.rows[0]!;
  assert.equal(row.stored.citationCounts.citing, 83, '被引总数已知');
  assert.equal(row.stored.citationPending?.citing, true, '被引仍带 +');
  assert.equal(row.stored.citationPending?.referenced, false, '参考文献已抓完');

  await controller.fillGaps();
  const outcome = controller.state.summary?.items[0];
  assert.ok(outcome, '条目必须有结果');
  const citations = outcome.writes.filter(write => write.kind === 'citations');
  assert.equal(citations.length, 1, `必须真的走到引文这一步：${JSON.stringify(outcome.writes)}`);
  assert.notEqual(citations[0]!.status, 'skipped', `引文不能被记成跳过：${JSON.stringify(citations[0])}`);
  assert.equal(controller.state.summary?.citationsPending, 1, '应记为引文待续抓');
  controller.dispose();
});
