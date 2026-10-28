import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderFailureError } from '../../../src/core/failure.js';
import { createCrossrefProvider } from '../../../src/modules/citations/providers/crossref.js';
import { workKey } from '../../../src/modules/citations/work-key.js';
import { createFakeHttp, seedIdentity } from './helpers.js';

const FETCHED_AT = '2026-01-02T03:04:05.000Z';

const CROSSREF_MESSAGE = {
  message: {
    DOI: '10.1234/seed',
    'reference-count': 3,
    'is-referenced-by-count': 0,
    reference: [
      { key: 'ref-1', DOI: '10.9999/RESOLVED', 'article-title': 'Resolved reference', year: '2018' },
      { key: 'ref-2', unstructured: 'Smith J. An unindexed paper. 1999.' },
      { key: 'ref-3', author: 'Doe, J.', year: '2001', 'journal-title': 'Some Journal' },
    ],
  },
};

describe('Crossref 来源', () => {
  it('只接受明确数字label作为原文编号，不把key或API数组下标当原文编号',async()=>{
    const {client}=createFakeHttp(()=>({body:{message:{reference:[{label:'[3]',DOI:'10.1000/third'},{label:'1',DOI:'10.1000/first'},{label:'2',unstructured:'No DOI'},{key:'ref-4',DOI:'10.1000/unknown'}],'reference-count':4}}}));
    const page=await createCrossrefProvider({http:client}).fetchPage({identity:seedIdentity(),direction:'references',cursor:null,limit:20,signal:new AbortController().signal,credential:null,fetchedAt:FETCHED_AT});
    assert.deepEqual(page.edges.map(edge=>edge.referenceNumber),[3,1,2,undefined]);
  });
  it('Plus Token 只通过请求头发送，匿名查询不携带此头', async()=>{
    const {client,requests}=createFakeHttp(()=>({body:CROSSREF_MESSAGE}));
    const provider=createCrossrefProvider({http:client});
    const base={identity:seedIdentity(),signal:new AbortController().signal,credential:'synthetic-plus'};
    await provider.fetchCounts(base);
    await provider.fetchPage({...base,direction:'references',cursor:null,limit:10,fetchedAt:FETCHED_AT});
    for(const req of requests){assert.equal(req.options?.headers?.['Crossref-Plus-API-Token'],'Bearer synthetic-plus');assert.equal(req.url.includes('synthetic-plus'),false);}
    await provider.fetchCounts({...base,credential:null});
    assert.equal(requests.at(-1)!.options?.headers?.['Crossref-Plus-API-Token'],undefined);
  });
  it('只支持参考文献方向', () => {
    const { client } = createFakeHttp(() => ({ body: CROSSREF_MESSAGE }));
    const provider = createCrossrefProvider({ http: client });
    assert.equal(provider.supports('references'), true);
    assert.equal(provider.supports('citations'), false);
  });

  it('无 DOI 的参考文献保留 unresolved=true + unresolvedLabel，不按题名猜配', async () => {
    const { client } = createFakeHttp(() => ({ body: CROSSREF_MESSAGE }));
    const provider = createCrossrefProvider({ http: client });
    const seed = seedIdentity();
    const page = await provider.fetchPage({
      identity: seed,
      direction: 'references',
      cursor: null,
      limit: 10,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: FETCHED_AT,
    });

    assert.equal(page.edges.length, 3);
    for (const edge of page.edges) {
      assert.equal(workKey(edge.citingWork), workKey(seed), '参考文献方向必须以当前文献为 citingWork');
    }

    const resolved = page.edges[0]!;
    assert.equal(resolved.unresolved, false);
    assert.equal(resolved.citedWork.doi, '10.9999/resolved');

    const unindexed = page.edges[1]!;
    assert.equal(unindexed.unresolved, true);
    assert.equal(unindexed.unresolvedLabel, 'Smith J. An unindexed paper. 1999.');
    assert.equal(unindexed.citedWork.doi, null, '不得从无标识记录推断 DOI');

    const noDoiButTitle = page.edges[2]!;
    assert.equal(noDoiButTitle.unresolved, true);
    assert.match(noDoiButTitle.unresolvedLabel ?? '', /Doe, J\./);
    assert.equal(noDoiButTitle.citedWork.doi, null);
    assert.ok(page.note && page.note.includes('缺少 DOI'), '必须说明存在未解析记录');
  });

  it('按 offset 本地分页，来源报告 reference-count', async () => {
    const { client, requests } = createFakeHttp(() => ({ body: CROSSREF_MESSAGE }));
    const provider = createCrossrefProvider({ http: client });
    const first = await provider.fetchPage({
      identity: seedIdentity(),
      direction: 'references',
      cursor: null,
      limit: 2,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: FETCHED_AT,
    });
    assert.equal(first.edges.length, 2);
    assert.equal(first.nextCursor, '2');
    assert.equal(first.exhausted, false);
    assert.equal(first.reportedCount, 3);
    assert.match(requests[0]!.url, /api\.crossref\.org\/works\/10\.1234%2Fseed/);

    const second = await provider.fetchPage({
      identity: seedIdentity(),
      direction: 'references',
      cursor: '2',
      limit: 2,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: FETCHED_AT,
    });
    assert.equal(second.edges.length, 1);
    assert.equal(second.nextCursor, null);
    assert.equal(second.exhausted, true);
  });

  it('被引方向直接 unsupported，不发请求', async () => {
    const { client, requests } = createFakeHttp(() => ({ body: CROSSREF_MESSAGE }));
    const provider = createCrossrefProvider({ http: client });
    await assert.rejects(
      provider.fetchPage({
        identity: seedIdentity(),
        direction: 'citations',
        cursor: null,
        limit: 5,
        signal: new AbortController().signal,
        credential: null,
        fetchedAt: FETCHED_AT,
      }),
      (error: unknown) =>
        error instanceof ProviderFailureError && error.providerError.code === 'unsupported',
    );
    assert.equal(requests.length, 0);
  });

  it('计数按来源独立返回：真实 0 写 0', async () => {
    const { client } = createFakeHttp(() => ({ body: CROSSREF_MESSAGE }));
    const provider = createCrossrefProvider({ http: client });
    const counts = await provider.fetchCounts({
      identity: seedIdentity(),
      signal: new AbortController().signal,
      credential: null,
    });
    assert.equal(counts.citingWorks, 0);
    assert.equal(counts.referencedWorks, 3);
  });

  it('没有 DOI 的身份无法用 Crossref 查询', async () => {
    const { client, requests } = createFakeHttp(() => ({ body: CROSSREF_MESSAGE }));
    const provider = createCrossrefProvider({ http: client });
    await assert.rejects(
      provider.fetchCounts({
        identity: seedIdentity({ doi: null }),
        signal: new AbortController().signal,
        credential: null,
      }),
      (error: unknown) =>
        error instanceof ProviderFailureError && error.providerError.code === 'unsupported',
    );
    assert.equal(requests.length, 0);
  });
});

it('同一任务的统计和参考文献本地分页只下载一次完整列表，新的任务重新查询',async()=>{
 const {client,requests}=createFakeHttp(()=>({body:CROSSREF_MESSAGE})),provider=createCrossrefProvider({http:client});
 const signal=new AbortController().signal,base={identity:seedIdentity(),signal,credential:null};
 await provider.fetchCounts(base);
 await provider.fetchPage({...base,direction:'references',cursor:null,limit:1,fetchedAt:FETCHED_AT});
 await provider.fetchPage({...base,direction:'references',cursor:'1',limit:1,fetchedAt:FETCHED_AT});
 assert.equal(requests.length,1);
 await provider.fetchCounts({...base,signal:new AbortController().signal});assert.equal(requests.length,2);
});

it('失败响应不进入任务缓存，重试能够重新请求',async()=>{
 let count=0;const {client,requests}=createFakeHttp(()=>++count===1?{status:503,body:{}}:{body:CROSSREF_MESSAGE});
 const provider=createCrossrefProvider({http:client}),request={identity:seedIdentity(),signal:new AbortController().signal,credential:null};
 await assert.rejects(provider.fetchCounts(request));await provider.fetchCounts(request);assert.equal(requests.length,2);
});
