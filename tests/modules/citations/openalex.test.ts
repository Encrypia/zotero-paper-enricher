import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderFailureError } from '../../../src/core/failure.js';
import { createOpenAlexProvider, parseAnnualCitations } from '../../../src/modules/citations/providers/openalex.js';
import { normalizeOpenAlexId, workKey } from '../../../src/modules/citations/work-key.js';
import { createFakeHttp, seedIdentity } from './helpers.js';

function failureCode(error: unknown): string {
  return error instanceof ProviderFailureError ? error.providerError.code : 'not-a-provider-error';
}

describe('OpenAlex 来源', () => {
  it('总引用请求同时传递年度计数，缺失与异常序列不冒认零', async () => {
    const {client}=createFakeHttp(()=>({body:{id:'https://openalex.org/W111',cited_by_count:120,counts_by_year:[{year:2025,cited_by_count:30},{year:2024,cited_by_count:10}]}}));
    const counts=await createOpenAlexProvider({http:client}).fetchCounts({identity:seedIdentity(),signal:new AbortController().signal,credential:null});
    assert.deepEqual(counts.citingWorksByYear,[{year:2024,count:10},{year:2025,count:30}]);
    assert.equal(parseAnnualCitations(undefined),null);
    assert.equal(parseAnnualCitations([{year:2025,cited_by_count:-1}]),null);
    assert.equal(parseAnnualCitations([{year:2025,cited_by_count:1},{year:2025,cited_by_count:2}]),null);
    assert.deepEqual(parseAnnualCitations([]),[]);
  });
  it('citations 方向用游标分页，且当前文献固定为 citedWork', async () => {
    const { client, requests } = createFakeHttp((url) => {
      if (url.includes('cursor=CURSOR-2')) {
        return {
          body: {
            meta: { count: 2, next_cursor: null },
            results: [
              { id: 'https://openalex.org/W3', doi: 'https://doi.org/10.1234/B', title: 'B work', publication_year: 2021 },
            ],
          },
        };
      }
      return {
        body: {
          meta: { count: 2, next_cursor: 'CURSOR-2' },
          results: [
            {
              id: 'https://openalex.org/W2',
              doi: 'https://doi.org/10.1234/A',
              title: 'A work',
              publication_year: 2019,
              authorships: [{ author: { display_name: 'Alice' } }],
            },
          ],
        },
      };
    });
    const provider = createOpenAlexProvider({ http: client });
    const seed = seedIdentity();

    const first = await provider.fetchPage({
      identity: seed,
      direction: 'citations',
      cursor: null,
      limit: 1,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    });

    assert.equal(requests.length, 1);
    assert.match(requests[0]!.url, /filter=cites:W111/);
    assert.match(requests[0]!.url, /cursor=\*/);
    assert.equal(first.edges.length, 1);
    const edge = first.edges[0]!;
    assert.equal(workKey(edge.citedWork), workKey(seed), '被引方向必须以当前文献为 citedWork');
    assert.equal(edge.citingWork.doi, '10.1234/a');
    assert.equal(edge.citingWork.title, 'A work');
    assert.equal(edge.citingWork.authors[0], 'Alice');
    assert.equal(first.nextCursor, 'CURSOR-2');
    assert.equal(first.exhausted, false);
    assert.equal(first.reportedCount, 2);

    const second = await provider.fetchPage({
      identity: seed,
      direction: 'citations',
      cursor: first.nextCursor,
      limit: 1,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    });
    assert.match(requests[1]!.url, /cursor=CURSOR-2/);
    assert.equal(second.edges.length, 1);
    assert.equal(second.nextCursor, null);
    assert.equal(second.exhausted, true);
    assert.equal(workKey(second.edges[0]!.citedWork), workKey(seed));
  });

  it('references 方向把当前文献作为 citingWork，并按 offset 本地分页', async () => {
    const { client, requests } = createFakeHttp(() => ({
      body: {
        id: 'https://openalex.org/W111',
        doi: 'https://doi.org/10.1234/seed',
        title: 'Seed Paper',
        referenced_works: ['https://openalex.org/W1', 'https://openalex.org/W2', 'https://openalex.org/W3'],
        referenced_works_count: 3,
      },
    }));
    const provider = createOpenAlexProvider({ http: client });
    const seed = seedIdentity({ openAlexId: null });

    const first = await provider.fetchPage({
      identity: seed,
      direction: 'references',
      cursor: null,
      limit: 2,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    });
    assert.equal(requests.length, 1);
    assert.equal(first.edges.length, 2);
    for (const edge of first.edges) {
      assert.equal(workKey(edge.citingWork), workKey(seed), 'references 方向必须以当前文献为 citingWork');
    }
    assert.deepEqual(
      first.edges.map((edge) => normalizeOpenAlexId(edge.citedWork.openAlexId)),
      ['W1', 'W2'],
    );
    assert.equal(first.nextCursor, '2');
    assert.equal(first.exhausted, false);
    assert.equal(first.reportedCount, 3);

    const second = await provider.fetchPage({
      identity: seed,
      direction: 'references',
      cursor: first.nextCursor,
      limit: 2,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: '2026-01-02T03:04:05.000Z',
    });
    assert.deepEqual(
      second.edges.map((edge) => normalizeOpenAlexId(edge.citedWork.openAlexId)),
      ['W3'],
    );
    assert.equal(second.nextCursor, null);
    assert.equal(second.exhausted, true);
  });

  it('计数缺失为 null、真实 0 写 0', async () => {
    const { client } = createFakeHttp(() => ({
      body: { id: 'https://openalex.org/W111', cited_by_count: 0 },
    }));
    const provider = createOpenAlexProvider({ http: client });
    const counts = await provider.fetchCounts({
      identity: seedIdentity({ openAlexId: null }),
      signal: new AbortController().signal,
      credential: null,
    });
    assert.equal(counts.citingWorks, 0);
    assert.equal(counts.referencedWorks, null);
  });

  it('429 归类为 rate_limited 且标记当前批次跳过', async () => {
    const { client } = createFakeHttp(() => ({ status: 429, body: {} }));
    const provider = createOpenAlexProvider({ http: client });
    await assert.rejects(
      provider.fetchPage({
        identity: seedIdentity(),
        direction: 'citations',
        cursor: null,
        limit: 5,
        signal: new AbortController().signal,
        credential: null,
        fetchedAt: '2026-01-02T03:04:05.000Z',
      }),
      (error: unknown) => {
        assert.equal(failureCode(error), 'rate_limited');
        const providerError = (error as ProviderFailureError).providerError;
        assert.equal(providerError.retryable, false);
        assert.equal(providerError.skipProviderForJob, true);
        return true;
      },
    );
  });

  it('缺少可用标识时返回 unsupported', async () => {
    const { client, requests } = createFakeHttp(() => ({ body: {} }));
    const provider = createOpenAlexProvider({ http: client });
    await assert.rejects(
      provider.fetchPage({
        identity: seedIdentity({ openAlexId: null, doi: null, pmid: null }),
        direction: 'citations',
        cursor: null,
        limit: 5,
        signal: new AbortController().signal,
        credential: null,
        fetchedAt: '2026-01-02T03:04:05.000Z',
      }),
      (error: unknown) => failureCode(error) === 'unsupported',
    );
    assert.equal(requests.length, 0);
  });

  it('凭据只进请求头，不进入 URL', async () => {
    const { client, requests } = createFakeHttp(() => ({
      body: { meta: { count: 0, next_cursor: null }, results: [] },
    }));
    const provider = createOpenAlexProvider({ http: client });
    await provider.fetchPage({
      identity: seedIdentity(),
      direction: 'citations',
      cursor: null,
      limit: 5,
      signal: new AbortController().signal,
      credential: 'openalex-secret-value',
      fetchedAt: '2026-01-02T03:04:05.000Z',
    });
    assert.equal(requests[0]!.options?.headers?.Authorization, 'Bearer openalex-secret-value');
    assert.ok(!requests[0]!.url.includes('openalex-secret-value'));
  });

  it('无Key游标401时用官方基础分页从已存位置继续，并保存基础分页断点',async()=>{
    const {client,requests}=createFakeHttp(url=>url.includes('cursor=')?{status:401,body:{error:'key required'}}:{body:{meta:{count:125},results:Array.from({length:url.includes('page=3')?25:50},(_,i)=>({id:`https://openalex.org/W${i+100}`,doi:`https://doi.org/10.9000/p${i}`}))}});
    const provider=createOpenAlexProvider({http:client});
    const base={identity:seedIdentity(),direction:'citations' as const,limit:50,signal:new AbortController().signal,credential:null,fetchedAt:'2026-10-26T00:00:00Z'};
    const next=await provider.fetchPage({...base,cursor:'OLD-CURSOR',resumeOffset:50});
    assert.match(requests[1]!.url,/page=2/);assert.equal(next.nextCursor,'basic:100');assert.equal(next.edges.length,50);
    const last=await provider.fetchPage({...base,cursor:next.nextCursor,resumeOffset:100});
    assert.equal(last.edges.length,25);assert.equal(last.exhausted,true);assert.equal(last.nextCursor,null);
  });

  it('无Key基础分页到达来源10000条限制时保留断点，不伪装抓完或绕过认证',async()=>{
    const {client,requests}=createFakeHttp(()=>({body:{}}));
    const provider=createOpenAlexProvider({http:client});
    await assert.rejects(provider.fetchPage({identity:seedIdentity(),direction:'citations',cursor:'basic:10000',resumeOffset:10000,limit:50,signal:new AbortController().signal,credential:null,fetchedAt:'2026-10-26T00:00:00Z'}),/10000/);
    assert.equal(requests.length,0);
  });
});

it('同一任务的OpenAlex参考文献分页复用整份数组，不重复下载解析工作对象',async()=>{
 const {client,requests}=createFakeHttp(()=>({body:{id:'https://openalex.org/W111',referenced_works:['https://openalex.org/W1','https://openalex.org/W2'],referenced_works_count:2}}));
 const provider=createOpenAlexProvider({http:client}),base={identity:seedIdentity(),signal:new AbortController().signal,credential:null};
 await provider.fetchCounts(base);
 const first=await provider.fetchPage({...base,direction:'references',cursor:null,limit:1,fetchedAt:'2026-10-28T00:00:00Z'});
 const next=await provider.fetchPage({...base,direction:'references',cursor:first.nextCursor,limit:1,fetchedAt:'2026-10-28T00:00:00Z'});
 assert.equal(next.exhausted,true);assert.equal(requests.length,1);
 await provider.fetchCounts({...base,signal:new AbortController().signal});assert.equal(requests.length,2);
});
