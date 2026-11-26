import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  AgentCatalogPort,
  AgentCitationNetworkView,
  AgentItemDetail,
  AgentRecommendationView,
} from '../../src/contracts/agent.js';
import { fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { failed, notFound, partial, succeeded } from '../../src/contracts/results.js';
import { createProviderError } from '../../src/contracts/errors.js';
import { createFakeEnrichment, createFakeLibrary, createHarness } from './fakes.js';
import { createRpcHarness } from './transport-helpers.js';
import { isReadOnlyTool } from '../../src/agent/surface.js';

const provenance = fixtureProvenance({ provider: 'zotero' });
const item = { libraryId: 1, itemKey: 'DETAIL01' };
const other = { libraryId: 1, itemKey: 'DETAIL02' };

function detail(itemKey: string): AgentItemDetail {
  return {
    item: { libraryId: 1, itemKey },
    itemType: 'journalArticle',
    title: `题名 ${itemKey}`,
    doi: `10.1000/${itemKey.toLowerCase()}`,
    year: 2025,
    journal: { title: '示例期刊', issn: '1234-5678' },
    authors: [{ creatorType: 'author', firstName: 'San', lastName: 'Zhang', name: null }],
    fields: {
      publicationTitle: '示例期刊',
      volume: '12',
      issue: null,
      pages: '1-9',
      language: 'en',
      url: null,
      extra: null,
    },
    tags: ['pe/sparse attention', 'user-tag'],
    collections: [{ libraryId: 1, collectionKey: 'COLL0001' }],
    missing: { abstract: false, fulltext: true },
    extras: {
      abstractCharacters: 120,
      note: '一句话结论',
      hasNote: true,
      keywords: ['sparse attention'],
      affiliationInstitutionCount: 1,
      affiliationCountryCount: 1,
      metrics: { impactFactor: 7.5, quartile: '1区', top: true, updatedAt: '2026-10-01T00:00:00.000Z' },
      citations: { citing: 20, references: 0 },
    },
  };
}

function citationGraph(
  itemKey: string,
  direction: 'references' | 'citations',
): Omit<AgentCitationNetworkView, 'nextCursor'> {
  return {
    item: { libraryId: 1, itemKey },
    direction,
    counts: [{ provider: 'openalex', count: 251, fetchedAt: '2026-10-01T00:00:00.000Z' }],
    neighbors: Array.from({ length: 5 }, (_unused, index) => ({
      doi: `10.3000/n${index}`,
      title: `邻居 ${index}`,
      year: 2020 + index,
      journalTitle: '邻居期刊',
      unresolved: false,
    })),
    coverage: [{ provider: 'openalex', fetched: 5, exhausted: false, truncatedReason: '分页预算' }],
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

function catalog(patch: Partial<AgentCatalogPort> = {}): AgentCatalogPort {
  return {
    details: async (refs) => succeeded(refs.map((ref) => detail(ref.itemKey)), provenance),
    collections: async () =>
      succeeded(
        [
          { libraryId: 1, collectionKey: 'COLL0002', name: '乙', parentCollectionKey: 'COLL0001', itemCount: 3 },
          { libraryId: 1, collectionKey: 'COLL0001', name: '甲', parentCollectionKey: null, itemCount: 9 },
        ],
        provenance,
      ),
    citationNetwork: async (ref, direction) => succeeded(citationGraph(ref.itemKey, direction), provenance),
    recommend: async (request) =>
      succeeded(
        Array.from({ length: Math.min(3, request.maxCandidates) }, (_unused, index): AgentRecommendationView => ({
          work: { doi: `10.2000/r${index}`, title: `候选 ${index}`, year: 2024, journalTitle: '候选期刊' },
          item: null,
          rank: index + 1,
          score: 1 - index / 10,
          reasons: ['cited_by_collection_item(2)'],
          statusFlags: [],
          missingData: [],
        })),
        provenance,
      ),
    ...patch,
  };
}

test('未接线目录端口时四个只读工具与写入工具都不可用，并给出明确原因', async () => {
  const harness = await createHarness({ library: createFakeLibrary(), enrichment: createFakeEnrichment() });
  const { client } = await harness.pair();
  const capabilities = await harness.surface.capabilities(client, harness.ctx);
  for (const name of [
    'get_item_details',
    'list_collections',
    'get_citation_network',
    'recommend_items',
    'add_to_collection',
  ]) {
    const tool = capabilities.tools.find((entry) => entry.name === name);
    assert.equal(tool?.available, false, `${name} 不应可用`);
    assert.match(tool?.unavailableReason ?? '', /未接线/);
  }
});

test('get_item_details 返回原始字段与插件附加信息，并跳过不存在的条目', async () => {
  const harness = await createHarness({
    library: createFakeLibrary(),
    // 端口只返回真实存在的条目：不存在的请求条目不会出现在结果里。
    catalog: catalog({
      details: async (refs) =>
        succeeded(
          refs.filter((ref) => ref.itemKey === item.itemKey).map((ref) => detail(ref.itemKey)),
          provenance,
        ),
    }),
  });
  const { client } = await harness.pair();
  const result = await harness.surface.getItemDetails(
    client,
    [item, { libraryId: 1, itemKey: 'MISSING1' }],
    harness.ctx,
  );
  assert.equal(result.status, 'partial');
  assert.equal(result.value?.items.length, 1);
  const row = result.value?.items[0]!;
  assert.equal(row.authors[0]?.lastName, 'Zhang');
  assert.equal(row.year, 2025);
  assert.equal(row.extras.metrics?.impactFactor, 7.5);
  assert.equal(row.extras.citations?.references, 0, '真实 0 必须与缺失区分');
  assert.ok(isReadOnlyTool('get_item_details'));
});

test('list_collections 按文库与上级排序，成员数缺失保留 null', async () => {
  const harness = await createHarness({
    library: createFakeLibrary(),
    catalog: catalog({
      collections: async () =>
        succeeded(
          [
            { libraryId: 1, collectionKey: 'B', name: '乙', parentCollectionKey: null, itemCount: null },
            { libraryId: 1, collectionKey: 'A', name: '甲', parentCollectionKey: null, itemCount: 0 },
          ],
          provenance,
        ),
    }),
  });
  const { client } = await harness.pair();
  const result = await harness.surface.listCollections(client, 1, harness.ctx);
  assert.deepEqual(result.value?.items.map((entry) => entry.collectionKey), ['A', 'B']);
  assert.equal(result.value?.items[0]?.itemCount, 0);
  assert.equal(result.value?.items[1]?.itemCount, null, '未知成员数不能写成 0');
});

test('get_citation_network 分页续读，并说明列表未抓全不等于总数', async () => {
  const harness = await createHarness({ library: createFakeLibrary(), catalog: catalog() });
  const { client } = await harness.pair();
  const first = await harness.surface.getCitationNetwork(client, item, 'references', 2, null, harness.ctx);
  assert.equal(first.status, 'partial');
  assert.equal(first.value?.neighbors.length, 2);
  assert.match(first.note ?? '', /列表还有 3 条/);
  assert.match(first.note ?? '', /不代表总计数/);
  assert.equal(first.value?.counts[0]?.count, 251);
  const cursor = first.value?.nextCursor;
  assert.ok(cursor);
  const second = await harness.surface.getCitationNetwork(client, item, 'references', 2, cursor, harness.ctx);
  assert.equal(second.value?.neighbors[0]?.doi, '10.3000/n2', '续读必须接着上一页');
});

test('get_citation_network 未缓存时 not_found，抓全时不再降级为 partial', async () => {
  const empty = await createHarness({
    library: createFakeLibrary(),
    catalog: catalog({ citationNetwork: async () => notFound([], '尚未缓存 citations 方向的引文图') }),
  });
  const first = await empty.pair();
  const missing = await empty.surface.getCitationNetwork(first.client, item, 'citations', 10, null, empty.ctx);
  assert.equal(missing.status, 'not_found');

  const complete = await createHarness({
    library: createFakeLibrary(),
    catalog: catalog({
      citationNetwork: async () =>
        succeeded(
          {
            ...citationGraph(item.itemKey, 'references'),
            coverage: [{ provider: 'openalex', fetched: 5, exhausted: true, truncatedReason: null }],
          },
          provenance,
        ),
    }),
  });
  const paired = await complete.pair();
  const result = await complete.surface.getCitationNetwork(paired.client, item, 'references', 10, null, complete.ctx);
  assert.equal(result.status, 'success');
  assert.equal(result.value?.nextCursor, null);
});

test('recommend_items 必须给 seeds 或 collection，返回按 rank 截断的候选', async () => {
  const harness = await createHarness({ library: createFakeLibrary(), catalog: catalog() });
  const { client } = await harness.pair();
  const rpc = createRpcHarness(harness, client);
  const refused = await rpc.call({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'recommend_items', arguments: {} },
  });
  const refusedBody = JSON.parse(refused.body ?? '{}') as {
    error?: { data?: { code?: string } };
    result?: { isError?: boolean };
  };
  assert.ok(
    refusedBody.error?.data?.code === 'invalid_request' || refusedBody.result?.isError === true,
    `空参数必须被拒绝：${refused.body}`,
  );

  const result = await harness.surface.recommendItems(
    client,
    {
      collection: { libraryId: 1, collectionKey: 'COLL0001' },
      includeSubcollections: false,
      seedItems: [],
      maxCandidates: 2,
    },
    harness.ctx,
  );
  assert.equal(result.value?.items.length, 2);
  assert.equal(result.value?.items[0]?.rank, 1);
  assert.equal(result.value?.items[0]?.item, null, '未入库候选的 item 必须是 null');
});

test('add_to_collection 需要 write_collection 权限，并如实转述写入结果与撤销令牌', async () => {
  const target = { libraryId: 1, collectionKey: 'COLL0001' };
  const harness = await createHarness({
    library: createFakeLibrary(),
    catalog: catalog(),
    collectionWriter: {
      add: async () => succeeded({ status: 'created', item: other, reason: null, undoToken: 'undo-1' }, provenance),
      remove: async () => succeeded({ status: 'removed', items: [other], reason: null, undoToken: 'undo-r' }, provenance),
    },
  });
  const { client } = await harness.pair();

  const readOnlyClient = {
    ...client,
    permissions: client.permissions.filter((permission) => permission !== 'write_collection'),
  };
  await assert.rejects(
    async () => harness.surface.addToCollection(readOnlyClient, { target, item: other, doi: null, title: null }, harness.ctx),
    /write_collection/,
  );

  const result = await harness.surface.addToCollection(client, { target, item: other, doi: null, title: null }, harness.ctx);
  assert.equal(result.value?.status, 'created');
  assert.equal(result.value?.undoToken, 'undo-1');
  assert.equal(isReadOnlyTool('add_to_collection'), false, '写入工具不能标成只读');
});

test('写入端口无结果时明确 failed，原因透传', async () => {
  const target = { libraryId: 1, collectionKey: 'COLL0001' };
  const harness = await createHarness({
    library: createFakeLibrary(),
    catalog: catalog(),
    collectionWriter: {
      add: async () => failed(createProviderError({ provider: 'storage', message: '文库只读' })),
      remove: async () => failed(createProviderError({ provider: 'storage', message: '文库只读' })),
    },
  });
  const { client } = await harness.pair();
  const result = await harness.surface.addToCollection(client, { target, item: other, doi: null, title: null }, harness.ctx);
  assert.equal(result.status, 'failed');
  assert.match(result.error?.message ?? '', /文库只读/);
});

test('add_to_collection 端口 partial 时保留结果与说明，不把已加入说成失败', async () => {
  const target = { libraryId: 1, collectionKey: 'COLL0001' };
  const harness = await createHarness({
    library: createFakeLibrary(),
    catalog: catalog(),
    collectionWriter: {
      remove: async () => succeeded({ status: 'removed', items: [other], reason: null, undoToken: 'undo-r' }, provenance),
      add: async () =>
        partial(
          { status: 'linked_existing', item: other, reason: '已存在同标识条目', undoToken: 'undo-2' },
          provenance,
          '来源未完全确认',
        ),
    },
  });
  const { client } = await harness.pair();
  const result = await harness.surface.addToCollection(
    client,
    { target, item: null, doi: '10.1000/x', title: null },
    harness.ctx,
  );
  assert.equal(result.status, 'partial');
  assert.equal(result.value?.status, 'linked_existing');
  assert.match(result.note ?? '', /来源未完全确认/);
});
