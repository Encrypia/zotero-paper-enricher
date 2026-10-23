import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CitationBudget, CitationEdge } from '../../../src/contracts/citations.js';
import { createMockJobContext } from '../../../src/contracts/mocks/index.js';
import { isValidProviderResult } from '../../../src/contracts/results.js';
import { ProviderFailureError } from '../../../src/core/failure.js';
import { createRateLimiter } from '../../../src/core/rate-limit.js';
import {
  citationError,
  createCitationsService,
  createOpenAlexProvider,
} from '../../../src/modules/citations/index.js';
import {
  createFakeHttp,
  createStubProvider,
  edgeFor,
  emptyPage,
  otherIdentity,
  seedIdentity,
  settingsStore,
} from './helpers.js';

const BUDGET: CitationBudget = { depth: 1, maxEdges: 20 };

describe('CitationsService.fetchEdges', () => {
  it('多页分页：抓完分页后 exhausted=true 且游标清空，结果仍声明不代表现实完整', async () => {
    const { client, requests } = createFakeHttp((url) => {
      if (url.includes('cursor=NEXT-1')) {
        return {
          body: {
            meta: { count: 3, next_cursor: null },
            results: [{ id: 'https://openalex.org/W3', doi: 'https://doi.org/10.1/c', title: 'C' }],
          },
        };
      }
      return {
        body: {
          meta: { count: 3, next_cursor: 'NEXT-1' },
          results: [
            { id: 'https://openalex.org/W1', doi: 'https://doi.org/10.1/a', title: 'A' },
            { id: 'https://openalex.org/W2', doi: 'https://doi.org/10.1/b', title: 'B' },
          ],
        },
      };
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'openalex' }]),
      http: client,
      providers: [createOpenAlexProvider({ http: client })],
      pageSize: 2,
    });
    const ctx = createMockJobContext();
    const result = await service.fetchEdges(seedIdentity(), 'citations', { depth: 1, maxEdges: 10 }, ctx);

    assert.equal(result.status, 'success');
    assert.ok(isValidProviderResult(result));
    const page = result.value!;
    assert.equal(page.edges.length, 3);
    assert.equal(requests.length, 2);
    assert.equal(page.coverage.length, 1);
    assert.equal(page.coverage[0]!.fetched, 3);
    assert.equal(page.coverage[0]!.exhausted, true);
    assert.equal(page.coverage[0]!.cursor, null);
    assert.equal(page.budgetReached, false);
    assert.match(page.provenance.note ?? '', /exhausted=true 只表示该来源的分页已抓完/);
    assert.ok(page.provenance.fetchedAt.includes('T'), 'provenance 必须带抓取时间');
    for (const edge of page.edges) {
      assert.equal(edge.citedWork.doi, '10.1234/seed');
    }
  });

  it('边数预算：达到 maxEdges 时 budgetReached=true 并标记 partial', async () => {
    const { client } = createFakeHttp(() => ({
      body: {
        meta: { count: 99, next_cursor: 'MORE' },
        results: [
          { id: 'https://openalex.org/W1', doi: 'https://doi.org/10.1/a' },
          { id: 'https://openalex.org/W2', doi: 'https://doi.org/10.1/b' },
        ],
      },
    }));
    const service = createCitationsService({
      settings: settingsStore([{ id: 'openalex' }]),
      http: client,
      providers: [createOpenAlexProvider({ http: client })],
      pageSize: 2,
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', { depth: 1, maxEdges: 2 }, createMockJobContext());
    assert.equal(result.status, 'partial');
    assert.equal(result.value!.budgetReached, true);
    assert.equal(result.value!.edges.length, 2);
    assert.match(result.note ?? '', /预算/);
  });

  it('429 跳过该来源（当前批次），其余来源仍可用', async () => {
    let clock = Date.now();
    const limiter = createRateLimiter({ minIntervalMs: 0, blockDurationMs: 60_000, now: () => clock });
    const toolCalls: string[] = [];
    const limited = createStubProvider({
      id: 'limited',
      label: 'Limited',
      async pages() {
        toolCalls.push('limited');
        throw new ProviderFailureError(citationError('rate_limited', 'HTTP 429', 'limited', 429));
      },
    });
    const seed = seedIdentity();
    const other = otherIdentity('10.1/citing');
    const ok = createStubProvider({
      id: 'ok',
      label: 'OK',
      async pages() {
        toolCalls.push('ok');
        return { ...emptyPage(), edges: [edgeFor(seed, 'citations', other, 'ok')], reportedCount: 1 };
      },
    });

    const service = createCitationsService({
      settings: settingsStore([{ id: 'limited' }, { id: 'ok' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [limited, ok],
      rateLimiter: limiter,
      blockDurationMs: 60_000,
    });
    const ctx = createMockJobContext();
    const result = await service.fetchEdges(seed, 'citations', BUDGET, ctx);

    assert.deepEqual(toolCalls, ['limited', 'ok']);
    assert.equal(result.status, 'partial');
    assert.equal(result.value!.edges.length, 1);
    assert.equal(result.attempts[0]!.error?.code, 'rate_limited');
    assert.equal(result.attempts[0]!.error?.skipProviderForJob, true);
    assert.equal(limiter.isBlocked('limited'), true);
    assert.match(result.note ?? '', /限流/);

    // 同一批次内再次请求：被限流的来源不再发请求。
    toolCalls.length = 0;
    const second = await service.fetchEdges(seed, 'citations', BUDGET, ctx);
    assert.deepEqual(toolCalls, ['ok']);
    assert.equal(second.status, 'partial');
    assert.match(second.note ?? '', /限流跳过状态/);
    clock += 120_000;
    assert.equal(limiter.isBlocked('limited'), false);
  });

  it('401/403 不重试：每个来源只请求一次', async () => {
    const { client, requests } = createFakeHttp(() => ({ status: 403, body: {} }));
    const service = createCitationsService({
      settings: settingsStore([{ id: 'openalex' }]),
      http: client,
      providers: [createOpenAlexProvider({ http: client })],
      sleep: async () => undefined,
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', BUDGET, createMockJobContext());
    assert.equal(result.status, 'failed');
    assert.equal(requests.length, 1);
    assert.equal(result.error?.code, 'access_denied');
    assert.equal(result.error?.retryable, false);
  });

  it('超时与 5xx 重试一次：先 503 后 200 成功', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const { client, requests } = createFakeHttp(() => {
      calls += 1;
      if (calls === 1) return { status: 503, body: {} };
      return {
        body: {
          meta: { count: 1, next_cursor: null },
          results: [{ id: 'https://openalex.org/W9', doi: 'https://doi.org/10.1/z' }],
        },
      };
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'openalex' }]),
      http: client,
      providers: [createOpenAlexProvider({ http: client })],
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', BUDGET, createMockJobContext());
    assert.equal(result.status, 'success');
    assert.equal(requests.length, 2);
    assert.equal(sleeps.length, 1);
    assert.ok(sleeps[0]! > 0, '重试前必须退避等待');
    assert.equal(result.value!.edges.length, 1);
  });

  it('5xx 连续两次后失败，不无限重试', async () => {
    const { client, requests } = createFakeHttp(() => ({ status: 502, body: {} }));
    const service = createCitationsService({
      settings: settingsStore([{ id: 'openalex' }]),
      http: client,
      providers: [createOpenAlexProvider({ http: client })],
      sleep: async () => undefined,
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', BUDGET, createMockJobContext());
    assert.equal(result.status, 'failed');
    assert.equal(requests.length, 2);
    assert.equal(result.error?.code, 'server_error');
  });

  it('途中取消：返回 cancelled，不把半截结果当成功', async () => {
    const ctx = createMockJobContext();
    const { client, requests } = createFakeHttp((url) => {
      ctx.cancel();
      assert.match(url, /cursor=\*/);
      return {
        body: {
          meta: { count: 10, next_cursor: 'PAGE-2' },
          results: [{ id: 'https://openalex.org/W1', doi: 'https://doi.org/10.1/a' }],
        },
      };
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'openalex' }]),
      http: client,
      providers: [createOpenAlexProvider({ http: client })],
      pageSize: 1,
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', BUDGET, ctx);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.value, null);
    assert.equal(requests.length, 1, '取消后不得继续翻页');
    assert.ok(result.attempts.some((attempt) => attempt.status === 'cancelled'));
  });

  it('同一来源的重复边去重，不同来源的同一条边各自保留', async () => {
    const seed = seedIdentity();
    const other = otherIdentity('10.9/other');
    const duplicated = edgeFor(seed, 'citations', other, 'first');
    const first = createStubProvider({
      id: 'first',
      label: 'First',
      async pages() {
        return { ...emptyPage(), edges: [duplicated, duplicated] };
      },
    });
    const second = createStubProvider({
      id: 'second',
      label: 'Second',
      async pages() {
        return { ...emptyPage(), edges: [edgeFor(seed, 'citations', other, 'second')] };
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'first' }, { id: 'second' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [first, second],
    });
    const result = await service.fetchEdges(seed, 'citations', BUDGET, createMockJobContext());
    assert.equal(result.value!.edges.length, 2);
    assert.deepEqual(result.value!.edges.map((edge) => edge.provenance.provider), ['first', 'second']);
  });

  it('按设置顺序请求来源，关闭的来源不请求', async () => {
    const order: string[] = [];
    const make = (id: string) =>
      createStubProvider({
        id,
        label: id,
        async pages() {
          order.push(id);
          return emptyPage();
        },
      });
    const service = createCitationsService({
      settings: settingsStore([
        { id: 'a', order: 1 },
        { id: 'b', order: 0 },
        { id: 'c', order: 2, enabled: false },
      ]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [make('a'), make('b'), make('c')],
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', BUDGET, createMockJobContext());
    assert.deepEqual(order, ['b', 'a']);
    assert.equal(result.status, 'not_found');
  });

  it('字段关闭时不发请求，返回 not_requested 并说明原因', async () => {
    const { client, requests } = createFakeHttp(() => ({ body: {} }));
    const service = createCitationsService({
      settings: settingsStore([{ id: 'openalex' }], { enabled: false }),
      http: client,
      providers: [createOpenAlexProvider({ http: client })],
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', BUDGET, createMockJobContext());
    assert.equal(result.status, 'not_requested');
    assert.match(result.note ?? '', /设置中关闭/);
    assert.equal(requests.length, 0);
  });

  it('来源不支持该方向时明确说明，不静默返回空图', async () => {
    const { client, requests } = createFakeHttp(() => ({ body: {} }));
    const service = createCitationsService({
      settings: settingsStore([{ id: 'crossref' }]),
      http: client,
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', BUDGET, createMockJobContext());
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /Crossref 不提供被引方向/);
    assert.equal(requests.length, 0);
  });

  it('凭据只经 credentialRef 解析，不进入结果说明', async () => {
    const seen: (string | null)[] = [];
    const seed = seedIdentity();
    const other = otherIdentity('10.5/x');
    const provider = createStubProvider({
      id: 'withkey',
      label: 'WithKey',
      async pages(request) {
        seen.push(request.credential);
        return { ...emptyPage(), edges: [edgeFor(seed, 'citations', other, 'withkey')] };
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'withkey', credentialRef: 'secure-ref-1' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [provider],
      credentials: {
        async resolve(ref) {
          assert.equal(ref, 'secure-ref-1');
          return 'top-secret-value';
        },
      },
    });
    const result = await service.fetchEdges(seed, 'citations', BUDGET, createMockJobContext());
    assert.deepEqual(seen, ['top-secret-value']);
    assert.ok(!(result.note ?? '').includes('top-secret-value'));
    assert.ok(!(result.value!.provenance.note ?? '').includes('top-secret-value'));
  });

  it('凭据解析器缺失时不阻断请求，只记录说明', async () => {
    const seed = seedIdentity();
    const other = otherIdentity('10.5/y');
    const provider = createStubProvider({
      id: 'nokey',
      label: 'NoKey',
      async pages() {
        return { ...emptyPage(), edges: [edgeFor(seed, 'citations', other, 'nokey')] };
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'nokey', credentialRef: 'missing-resolver' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [provider],
    });
    const result = await service.fetchEdges(seed, 'citations', BUDGET, createMockJobContext());
    assert.equal(result.value!.edges.length, 1);
    assert.match(result.value!.provenance.note ?? '', /未提供凭据解析器/);
  });

  it('达到每来源分页上限时记为截断而不是完整', async () => {
    let page = 0;
    const provider = createStubProvider({
      id: 'endless',
      label: 'Endless',
      async pages() {
        page += 1;
        return {
          ...emptyPage(),
          edges: [edgeFor(seedIdentity(), 'citations', otherIdentity(`10.7/${page}`), 'endless')],
          nextCursor: `p${page + 1}`,
          exhausted: false,
          reportedCount: 99,
        };
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'endless' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [provider],
      maxPagesPerProvider: 2,
      pageSize: 1,
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', BUDGET, createMockJobContext());
    assert.equal(provider.pageRequests.length, 2);
    assert.equal(result.status, 'partial');
    assert.match(result.value!.coverage[0]!.truncatedReason ?? '', /分页上限/);
    assert.equal(result.value!.coverage[0]!.exhausted, false);
    assert.ok(result.value!.coverage[0]!.cursor !== null);
  });

  it('同一来源内按最小间隔等待，避免并发压垮接口', async () => {
    const sleeps: number[] = [];
    let limiterClock = 0;
    const limiter = createRateLimiter({ minIntervalMs: 1_000, now: () => limiterClock });
    const provider = createStubProvider({
      id: 'paced',
      label: 'Paced',
      async pages(request) {
        limiterClock += 100;
        if (request.cursor === null) {
          return {
            ...emptyPage(),
            edges: [edgeFor(seedIdentity(), 'citations', otherIdentity('10.8/1'), 'paced')],
            nextCursor: 'p2',
            exhausted: false,
          };
        }
        return { ...emptyPage(), edges: [] };
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'paced' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [provider],
      rateLimiter: limiter,
      pageSize: 1,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await service.fetchEdges(seedIdentity(), 'citations', BUDGET, createMockJobContext());
    assert.ok(sleeps.includes(900), `第二次请求前应等待剩余最小间隔，实际 ${sleeps.join(',')}`);
  });
});

describe('CitationsService.oneHopCandidates', () => {
  it('合并两个方向的一跳候选、去重并排除当前文献', async () => {
    const seed = seedIdentity();
    const cited = otherIdentity('10.10/cited');
    const citing = otherIdentity('10.10/citing');
    const provider = createStubProvider({
      id: 'stub',
      label: 'Stub',
      async pages(request) {
        const other = request.direction === 'references' ? cited : citing;
        return { ...emptyPage(), edges: [edgeFor(seed, request.direction, other, 'stub')] };
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'stub' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [provider],
    });
    const result = await service.oneHopCandidates(seed, BUDGET, createMockJobContext());
    assert.equal(result.status, 'success');
    assert.deepEqual(result.value!.map((work) => work.doi).sort(), ['10.10/cited', '10.10/citing']);
    // 调用方（recommendations）负责入库；本方法只返回候选，不写文库。
    assert.equal(provider.pageRequests.length, 2);
  });

  it('取消时返回 cancelled，不返回半截候选', async () => {
    const ctx = createMockJobContext();
    const seed = seedIdentity();
    const provider = createStubProvider({
      id: 'stub',
      label: 'Stub',
      async pages(request) {
        ctx.cancel();
        return { ...emptyPage(), edges: [edgeFor(seed, request.direction, otherIdentity('10.11/x'), 'stub')] };
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'stub' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [provider],
    });
    const result = await service.oneHopCandidates(seed, BUDGET, ctx);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.value, null);
  });

  it('两个方向都失败时返回 failed', async () => {
    const broken = createStubProvider({
      id: 'broken',
      label: 'Broken',
      async pages() {
        throw new ProviderFailureError(citationError('server_error', 'HTTP 500', 'broken', 500));
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'broken' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [broken],
      sleep: async () => undefined,
    });
    const result = await service.oneHopCandidates(seedIdentity(), BUDGET, createMockJobContext());
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'server_error');
  });
});

describe('CitationsService 与真实适配器联调（假 HTTP）', () => {
  it('Crossref 端到端保留无标识参考文献', async () => {
    const { client } = createFakeHttp(() => ({
      body: {
        message: {
          'reference-count': 1,
          reference: [{ key: 'r1', unstructured: 'Anonymous proceedings note, no DOI' }],
        },
      },
    }));
    const service = createCitationsService({
      settings: settingsStore([{ id: 'crossref' }]),
      http: client,
    });
    const result = await service.fetchEdges(seedIdentity(), 'references', BUDGET, createMockJobContext());
    assert.equal(result.status, 'success');
    const edges: CitationEdge[] = result.value!.edges;
    assert.equal(edges.length, 1);
    assert.equal(edges[0]!.unresolved, true);
    assert.equal(edges[0]!.unresolvedLabel, 'Anonymous proceedings note, no DOI');
    assert.equal(edges[0]!.citedWork.doi, null);
    assert.equal(edges[0]!.citingWork.doi, '10.1234/seed');
  });

  it('provider 抛出的未分类异常按 unknown 失败，不会静默当作空结果', async () => {
    const provider = createStubProvider({
      id: 'boom',
      label: 'Boom',
      async pages() {
        throw new Error('unexpected internal failure');
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'boom' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [provider],
      sleep: async () => undefined,
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', BUDGET, createMockJobContext());
    assert.equal(result.status, 'failed');
    assert.ok(result.error);
    assert.equal(result.error?.code, 'unknown');
  });
});
