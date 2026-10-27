import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockJobContext } from '../../../src/contracts/mocks/index.js';
import { ProviderFailureError } from '../../../src/core/failure.js';
import {
  bibliographicCouplingCount,
  citationError,
  coCitationCount,
  createCitationsService,
  resolveEdgeDisplay,
  resolvePageDisplay,
} from '../../../src/modules/citations/index.js';
import { createFakeHttp, createStubProvider, edgeFor, otherIdentity, seedIdentity, settingsStore } from './helpers.js';

describe('每来源计数', () => {
  it('年度来源与累计首选来源分别保存，不跨来源相加，保留十年覆盖与抓取时间',async()=>{
    const other=createStubProvider({id:'other',counts:()=>({citingWorks:300,referencedWorks:10,sourceUrl:null})});
    const oa=createStubProvider({id:'openalex',counts:()=>({citingWorks:250,referencedWorks:10,sourceUrl:null,citingWorksByYear:[{year:2010,count:99},{year:2025,count:20},{year:2027,count:99}]})});
    const service=createCitationsService({settings:settingsStore([{id:'other'},{id:'openalex'}]),http:createFakeHttp(()=>({body:{}})).client,providers:[other,oa]});
    const ctx=createMockJobContext();const result=await service.statistics(seedIdentity(),ctx);
    assert.equal(result.value?.citingWorks,300);
    assert.equal(result.value?.annualCitations?.provider,'openalex');
    assert.equal(result.value?.annualCitations?.fetchedAt,ctx.now());
    assert.equal(result.value?.annualCitations?.throughYear,2026);
    assert.equal(result.value?.annualCitations?.fromYear,2017);
    assert.deepEqual(result.value?.annualCitations?.counts,[{year:2025,count:20}]);
  });
  it('不同来源计数各自保留、不相加；顶层只取首选来源', async () => {
    const a = createStubProvider({
      id: 'a',
      label: 'A',
      counts: () => ({ citingWorks: 100, referencedWorks: 40, sourceUrl: 'https://a.invalid/work' }),
    });
    const b = createStubProvider({
      id: 'b',
      label: 'B',
      counts: () => ({ citingWorks: 80, referencedWorks: 30, sourceUrl: 'https://b.invalid/work' }),
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'a' }, { id: 'b' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [a, b],
    });

    const detail = await service.statisticsDetail(seedIdentity(), createMockJobContext());
    const perSource = detail.value!.statistics.perSource;
    assert.deepEqual(
      perSource.map((entry) => [entry.provider, entry.count]),
      [
        ['a', 100],
        ['b', 80],
      ],
    );

    const statistics = detail.value!.statistics;
    assert.equal(statistics.preferredSource, 'a');
    assert.equal(statistics.citingWorks, 100);
    assert.notEqual(statistics.citingWorks, 180, '不同来源的被引计数不得相加');
    assert.equal(statistics.referencedWorks, 40);
    assert.equal(statistics.coCitations, null, '共同被引不是被引计数，不得填入');
    assert.equal(statistics.sharedReferences, null, '文献耦合不是参考文献数，不得填入');

    // 契约外的明细保留每来源的参考文献计数，避免信息丢失。
    assert.deepEqual(
      detail.value!.perSource.map((entry) => [entry.provider, entry.citingWorks, entry.referencedWorks]),
      [
        ['a', 100, 40],
        ['b', 80, 30],
      ],
    );
    assert.match(detail.value!.statistics.work.title ?? '', /Seed Paper/);
  });

  it('首选来源按设置顺序，而不是按数值大小', async () => {
    const a = createStubProvider({ id: 'a', label: 'A', counts: () => ({ citingWorks: 5, referencedWorks: 1, sourceUrl: null }) });
    const b = createStubProvider({ id: 'b', label: 'B', counts: () => ({ citingWorks: 500, referencedWorks: 2, sourceUrl: null }) });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'b', order: 0 }, { id: 'a', order: 1 }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [a, b],
    });
    const result = await service.statistics(seedIdentity(), createMockJobContext());
    assert.equal(result.value!.preferredSource, 'b');
    assert.equal(result.value!.citingWorks, 500);
    assert.equal(result.value!.perSource.length, 2);
  });

  it('首选来源缺被引数时顺延到能给出被引数的来源，且不混用其他来源', async () => {
    const a = createStubProvider({ id: 'a', label: 'A', counts: () => ({ citingWorks: null, referencedWorks: 12, sourceUrl: null }) });
    const b = createStubProvider({ id: 'b', label: 'B', counts: () => ({ citingWorks: 7, referencedWorks: 3, sourceUrl: null }) });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'a' }, { id: 'b' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [a, b],
    });
    const result = await service.statistics(seedIdentity(), createMockJobContext());
    assert.equal(result.value!.preferredSource, 'b');
    assert.equal(result.value!.citingWorks, 7);
    assert.equal(result.value!.referencedWorks, 3);
    assert.deepEqual(result.value!.perSource.map((entry) => entry.count), [null, 7]);
  });

  it('部分来源失败时整体 partial，失败来源不进入 perSource 也不填 0', async () => {
    const ok = createStubProvider({ id: 'ok', label: 'OK', counts: () => ({ citingWorks: 9, referencedWorks: 4, sourceUrl: null }) });
    const broken = createStubProvider({
      id: 'broken',
      label: 'Broken',
      async counts() {
        throw new ProviderFailureError(citationError('server_error', 'HTTP 500', 'broken', 500));
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'ok' }, { id: 'broken' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [ok, broken],
      sleep: async () => undefined,
    });
    const detail = await service.statisticsDetail(seedIdentity(), createMockJobContext());
    assert.equal(detail.status, 'partial');
    assert.equal(detail.value!.statistics.perSource.length, 1);
    assert.equal(detail.value!.statistics.perSource[0]!.count, 9);
    const brokenDetail = detail.value!.perSource.find((entry) => entry.provider === 'broken');
    assert.ok(brokenDetail);
    assert.equal(brokenDetail.citingWorks, null);
    assert.equal(brokenDetail.error?.code, 'server_error');
    assert.match(detail.note ?? '', /Broken 计数获取失败/);
  });

  it('全部来源失败时返回 failed，而不是 0 被引', async () => {
    const broken = createStubProvider({
      id: 'broken',
      label: 'Broken',
      async counts() {
        throw new ProviderFailureError(citationError('access_denied', 'HTTP 403', 'broken', 403));
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'broken' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [broken],
    });
    const result = await service.statistics(seedIdentity(), createMockJobContext());
    assert.equal(result.status, 'failed');
    assert.equal(result.value, null);
    assert.equal(result.error?.code, 'access_denied');
  });

  it('字段关闭时 statistics 返回 not_requested', async () => {
    const service = createCitationsService({
      settings: settingsStore([{ id: 'a' }], { enabled: false }),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [createStubProvider({ id: 'a' })],
    });
    const result = await service.statistics(seedIdentity(), createMockJobContext());
    assert.equal(result.status, 'not_requested');
    assert.match(result.note ?? '', /设置中关闭/);
  });
});

describe('共同被引与文献耦合是两个统计量', () => {
  it('文献耦合看参考文献交集，共同被引看引用方交集，两者不可互换', () => {
    const seedReferences = [otherIdentity('10.1/r1'), otherIdentity('10.1/r2'), otherIdentity('10.1/r3')];
    const peerReferences = [otherIdentity('10.1/r2'), otherIdentity('10.1/r3'), otherIdentity('10.1/r4')];
    const coupling = bibliographicCouplingCount(seedReferences, peerReferences);
    assert.equal(coupling, 2, '共享参考文献数');

    const seedCitingWorks = [otherIdentity('10.2/c1'), otherIdentity('10.2/c2')];
    const peerCitingWorks = [otherIdentity('10.2/c2'), otherIdentity('10.2/c3')];
    const coCitation = coCitationCount(seedCitingWorks, peerCitingWorks);
    assert.equal(coCitation, 1, '同时引用两者的文献数');

    // 把集合用错，数值就会变成另一个统计量的结果：这正是“不得混淆”的可检测证据。
    assert.equal(coCitationCount(seedReferences, peerReferences), coupling);
    assert.equal(bibliographicCouplingCount(seedCitingWorks, peerCitingWorks), coCitation);
    assert.notEqual(coupling, coCitation);
  });
});

describe('多来源同一条边的展示', () => {
  it('按来源优先级取最高者，非首选才标注', () => {
    const seed = seedIdentity();
    const other = otherIdentity('10.1/shared');
    const openalex = edgeFor(seed, 'citations', other, 'openalex');
    const s2 = edgeFor(seed, 'citations', other, 'semantic_scholar');

    const preferred = resolveEdgeDisplay([s2, openalex], ['openalex', 'semantic_scholar']);
    assert.equal(preferred.edge?.provenance.provider, 'openalex');
    assert.equal(preferred.isFallback, false);
    assert.equal(preferred.annotatedProvider, null);
    assert.equal(preferred.sources.length, 2, '多来源记录必须全部保留');

    const fallback = resolveEdgeDisplay([s2], ['openalex', 'semantic_scholar']);
    assert.equal(fallback.edge?.provenance.provider, 'semantic_scholar');
    assert.equal(fallback.isFallback, true);
    assert.equal(fallback.annotatedProvider, 'semantic_scholar');

    const none = resolveEdgeDisplay([], ['openalex']);
    assert.equal(none.edge, null);
  });

  it('整页按逻辑边分组后逐个选择来源', () => {
    const seed = seedIdentity();
    const a = otherIdentity('10.1/a');
    const b = otherIdentity('10.1/b');
    const display = resolvePageDisplay(
      [
        edgeFor(seed, 'citations', a, 'openalex'),
        edgeFor(seed, 'citations', a, 'semantic_scholar'),
        edgeFor(seed, 'citations', b, 'semantic_scholar'),
      ],
      ['openalex', 'semantic_scholar'],
    );
    assert.equal(display.length, 2);
    assert.equal(display[0]!.edge?.provenance.provider, 'openalex');
    assert.equal(display[1]!.edge?.provenance.provider, 'semantic_scholar');
    assert.equal(display[1]!.isFallback, true);
  });
});
