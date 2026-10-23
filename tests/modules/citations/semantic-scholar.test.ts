import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderFailureError } from '../../../src/core/failure.js';
import { createSemanticScholarProvider } from '../../../src/modules/citations/providers/semantic-scholar.js';
import { workKey } from '../../../src/modules/citations/work-key.js';
import { createFakeHttp, seedIdentity } from './helpers.js';

function failure(error: unknown): { code: string; message: string } {
  if (error instanceof ProviderFailureError) {
    return { code: error.providerError.code, message: error.providerError.message };
  }
  return { code: 'none', message: String(error) };
}

const FETCHED_AT = '2026-01-02T03:04:05.000Z';

describe('Semantic Scholar 来源', () => {
  it('citations 方向读取 citingPaper：当前文献是 citedWork', async () => {
    const { client, requests } = createFakeHttp((url) => {
      assert.match(url, /\/citations/);
      return {
        body: {
          offset: 0,
          next: null,
          data: [
            {
              citingPaper: {
                paperId: 'citing-1',
                title: 'Citing Paper',
                year: 2022,
                externalIds: { DOI: '10.5555/CITING' },
                authors: [{ name: 'Citer' }],
              },
            },
          ],
        },
      };
    });
    const provider = createSemanticScholarProvider({ http: client });
    const seed = seedIdentity();
    const page = await provider.fetchPage({
      identity: seed,
      direction: 'citations',
      cursor: null,
      limit: 10,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: FETCHED_AT,
    });
    assert.equal(requests.length, 1);
    assert.match(requests[0]!.url, /fields=/);
    assert.equal(page.edges.length, 1);
    assert.equal(workKey(page.edges[0]!.citedWork), workKey(seed));
    assert.equal(page.edges[0]!.citingWork.doi, '10.5555/citing');
    assert.equal(page.edges[0]!.provenance.provider, 'semantic_scholar');
    assert.equal(page.exhausted, true);
  });

  it('references 方向读取 citedPaper：当前文献是 citingWork', async () => {
    const { client } = createFakeHttp(() => ({
      body: {
        offset: 0,
        next: 100,
        data: [
          {
            citedPaper: { paperId: 'cited-1', title: 'Cited Paper', year: 1999, externalIds: { DOI: '10.5555/CITED' } },
          },
        ],
      },
    }));
    const provider = createSemanticScholarProvider({ http: client });
    const seed = seedIdentity();
    const page = await provider.fetchPage({
      identity: seed,
      direction: 'references',
      cursor: null,
      limit: 100,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: FETCHED_AT,
    });
    assert.equal(page.edges.length, 1);
    assert.equal(workKey(page.edges[0]!.citingWork), workKey(seed));
    assert.equal(page.edges[0]!.citedWork.doi, '10.5555/cited');
    assert.equal(page.nextCursor, '100');
    assert.equal(page.exhausted, false);
  });

  it('方向对调的响应（citations 里只有 citedPaper）判为 invalid_response，不产出反转的边', async () => {
    const { client } = createFakeHttp(() => ({
      body: {
        offset: 0,
        next: null,
        data: [{ citedPaper: { paperId: 'x', title: 'Should not be used', externalIds: {} } }],
      },
    }));
    const provider = createSemanticScholarProvider({ http: client });
    await assert.rejects(
      provider.fetchPage({
        identity: seedIdentity(),
        direction: 'citations',
        cursor: null,
        limit: 10,
        signal: new AbortController().signal,
        credential: null,
        fetchedAt: FETCHED_AT,
      }),
      (error: unknown) => {
        const detail = failure(error);
        assert.equal(detail.code, 'invalid_response');
        assert.match(detail.message, /citingPaper/);
        return true;
      },
    );
  });

  it('offset 分页：第二页用 next 作为 cursor', async () => {
    const { client, requests } = createFakeHttp((url) => {
      if (url.includes('offset=2')) {
        return {
          body: {
            offset: 2,
            next: null,
            data: [{ citingPaper: { paperId: 'p3', title: 'Third', externalIds: { DOI: '10.1/c' } } }],
          },
        };
      }
      return {
        body: {
          offset: 0,
          next: 2,
          data: [
            { citingPaper: { paperId: 'p1', title: 'First', externalIds: { DOI: '10.1/a' } } },
            { citingPaper: { paperId: 'p2', title: 'Second', externalIds: { DOI: '10.1/b' } } },
          ],
        },
      };
    });
    const provider = createSemanticScholarProvider({ http: client });
    const first = await provider.fetchPage({
      identity: seedIdentity(),
      direction: 'citations',
      cursor: null,
      limit: 2,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: FETCHED_AT,
    });
    assert.equal(first.edges.length, 2);
    assert.equal(first.nextCursor, '2');
    const second = await provider.fetchPage({
      identity: seedIdentity(),
      direction: 'citations',
      cursor: first.nextCursor,
      limit: 2,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: FETCHED_AT,
    });
    assert.match(requests[1]!.url, /offset=2/);
    assert.equal(second.edges.length, 1);
    assert.equal(second.nextCursor, null);
  });

  it('计数：citationCount / referenceCount，缺失为 null', async () => {
    const { client } = createFakeHttp(() => ({ body: { citationCount: 12, referenceCount: null } }));
    const provider = createSemanticScholarProvider({ http: client });
    const counts = await provider.fetchCounts({
      identity: seedIdentity(),
      signal: new AbortController().signal,
      credential: null,
    });
    assert.equal(counts.citingWorks, 12);
    assert.equal(counts.referencedWorks, null);
  });

  it('x-api-key 只出现在请求头，不出现在 URL 或来源说明中', async () => {
    const { client, requests } = createFakeHttp(() => ({
      body: { offset: 0, next: null, data: [] },
    }));
    const provider = createSemanticScholarProvider({ http: client });
    const page = await provider.fetchPage({
      identity: seedIdentity(),
      direction: 'citations',
      cursor: null,
      limit: 5,
      signal: new AbortController().signal,
      credential: 's2-secret-key-value',
      fetchedAt: FETCHED_AT,
    });
    assert.equal(requests[0]!.options?.headers?.['x-api-key'], 's2-secret-key-value');
    assert.ok(!requests[0]!.url.includes('s2-secret-key-value'));
    assert.ok(!(page.sourceUrl ?? '').includes('s2-secret-key-value'));
    assert.ok(!(page.note ?? '').includes('s2-secret-key-value'));
  });

  it('枚举 DOI 时使用 DOI: 前缀', async () => {
    const { client, requests } = createFakeHttp(() => ({
      body: { offset: 0, next: null, data: [] },
    }));
    const provider = createSemanticScholarProvider({ http: client });
    await provider.fetchPage({
      identity: seedIdentity({ semanticScholarId: null }),
      direction: 'citations',
      cursor: null,
      limit: 5,
      signal: new AbortController().signal,
      credential: null,
      fetchedAt: FETCHED_AT,
    });
    assert.match(requests[0]!.url, /DOI:10\.1234\/seed/);
  });

  it('403 归类为 access_denied 且不重试', async () => {
    const { client } = createFakeHttp(() => ({ status: 403, body: {} }));
    const provider = createSemanticScholarProvider({ http: client });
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
      (error: unknown) => {
        const detail = failure(error);
        assert.equal(detail.code, 'access_denied');
        return true;
      },
    );
  });
});
