import assert from 'node:assert/strict';
import test from 'node:test';
import { setup, seedItem, type SetupOptions } from './helpers.js';
import { fixtureItemRef } from '../../../src/contracts/mocks/index.js';
import { CONTRACTS_VERSION } from '../../../src/contracts/version.js';

/**
 * 「待续抓」（单元格的「+」）只看现在启用的来源。
 *
 * 真实场景：被引 83 条由 OpenAlex 抓完，只剩 Semantic Scholar 一直 429。
 * 用户把 Semantic Scholar 停用后，那条「+」必须消失，也不该再被补全重试；
 * 重新启用时又要能恢复。
 */
async function recordWithOnlySemanticScholarPending(serviceOptions?: SetupOptions['serviceOptions']) {
  const fixture = setup({
    items: [seedItem({ fields: { DOI: '10.2528/pier04040901' } })],
    ...(serviceOptions ? { serviceOptions } : {}),
  });
  const ref = fixtureItemRef({ itemKey: 'ITEM0001' });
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
  const read = await fixture.storage.readCitationSummary!(identity, 'citations', fixture.ctx);
  return read.value!;
}

test('停用 Semantic Scholar 后，只剩它未完成的条目不再算待续抓', async () => {
  const summary = await recordWithOnlySemanticScholarPending({ activeCitationProviders: () => ['openalex'] });
  assert.equal(summary.count, 83);
  assert.equal(summary.pending, false, '已停用的来源不能再撑着「+」');
  assert.equal(
    summary.coverage.some(value => value.provider === 'semantic_scholar'),
    true,
    '覆盖记录本身要保留，重新启用时还能续抓',
  );
});

test('Semantic Scholar 仍启用时保持待续抓', async () => {
  const summary = await recordWithOnlySemanticScholarPending({
    activeCitationProviders: () => ['openalex', 'semantic_scholar'],
  });
  assert.equal(summary.pending, true, '启用的来源没抓完，就要继续显示 +');
});

test('引文来源全部停用时不算待续抓；未注入启用列表时行为不变', async () => {
  const none = await recordWithOnlySemanticScholarPending({ activeCitationProviders: () => [] });
  assert.equal(none.pending, false, '没有可用来源时不该无限显示 +');

  const untouched = await recordWithOnlySemanticScholarPending();
  assert.equal(untouched.pending, true, '旧调用方不传列表时保持原判');
});
