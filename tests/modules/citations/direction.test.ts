import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CitationBudget } from '../../../src/contracts/citations.js';
import { createMockJobContext } from '../../../src/contracts/mocks/index.js';
import {
  createCitationsService,
  enforceEdgeDirection,
  isEdgeDirectionConsistent,
  orientEdge,
  workKey,
} from '../../../src/modules/citations/index.js';
import {
  createFakeHttp,
  createProvenanceStub,
  createStubProvider,
  emptyPage,
  otherIdentity,
  seedIdentity,
  settingsStore,
} from './helpers.js';

const BUDGET: CitationBudget = { depth: 1, maxEdges: 20 };

describe('边方向 citingWork → citedWork', () => {
  it('orientEdge 按方向放置当前文献', () => {
    const seed = seedIdentity();
    const other = otherIdentity('10.1/other');
    const provenance = createProvenanceStub('openalex');

    const asCited = orientEdge(seed, 'citations', other, provenance);
    assert.equal(workKey(asCited.citedWork), workKey(seed));
    assert.equal(workKey(asCited.citingWork), workKey(other));

    const asCiting = orientEdge(seed, 'references', other, provenance);
    assert.equal(workKey(asCiting.citingWork), workKey(seed));
    assert.equal(workKey(asCiting.citedWork), workKey(other));
  });

  it('方向断言能检出反转（负向对照：原样输出会失败）', () => {
    const seed = seedIdentity();
    const other = otherIdentity('10.1/other');
    // 故意用 references 的写法构造 citations 方向的边，即模拟“把 citing/cited 写反”。
    const reversed = orientEdge(seed, 'references', other, createProvenanceStub('openalex'));
    assert.equal(isEdgeDirectionConsistent(reversed, seed, 'citations'), false);
    assert.equal(isEdgeDirectionConsistent(reversed, seed, 'references'), true);

    const correct = orientEdge(seed, 'citations', other, createProvenanceStub('openalex'));
    assert.equal(isEdgeDirectionConsistent(correct, seed, 'citations'), true);
    assert.notEqual(
      `${workKey(reversed.citingWork)}->${workKey(reversed.citedWork)}`,
      `${workKey(correct.citingWork)}->${workKey(correct.citedWork)}`,
    );
  });

  it('enforceEdgeDirection 交换写反的两端；无法判定时不乱改', () => {
    const seed = seedIdentity();
    const other = otherIdentity('10.1/other');
    const reversed = orientEdge(seed, 'references', other, createProvenanceStub('semantic_scholar'));

    const enforced = enforceEdgeDirection(reversed, seed, 'citations');
    assert.equal(enforced.corrected, true);
    assert.equal(workKey(enforced.edge.citedWork), workKey(seed));
    assert.equal(workKey(enforced.edge.citingWork), workKey(other));

    const unrelated = orientEdge(
      otherIdentity('10.2/a'),
      'references',
      otherIdentity('10.2/b'),
      createProvenanceStub('semantic_scholar'),
    );
    const untouched = enforceEdgeDirection(unrelated, seed, 'citations');
    assert.equal(untouched.corrected, false);
    assert.equal(workKey(untouched.edge.citingWork), workKey(unrelated.citingWork));
  });

  it('来源返回写反的边时，服务纠正并在说明里标出', async () => {
    const seed = seedIdentity();
    const other = otherIdentity('10.4/other');
    const reversed = orientEdge(seed, 'references', other, createProvenanceStub('buggy'));
    const buggy = createStubProvider({
      id: 'buggy',
      label: 'Buggy',
      async pages() {
        return { ...emptyPage(), edges: [reversed] };
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'buggy' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [buggy],
    });

    const result = await service.fetchEdges(seed, 'citations', BUDGET, createMockJobContext());
    const edges = result.value!.edges;
    assert.equal(edges.length, 1);
    // 若服务原样透传，下面两行会失败：这正是反转检测点。
    assert.equal(isEdgeDirectionConsistent(edges[0]!, seed, 'citations'), true);
    assert.equal(workKey(edges[0]!.citingWork), workKey(other));
    assert.equal(workKey(edges[0]!.citedWork), workKey(seed));
    assert.equal(result.status, 'partial');
    assert.match(result.value!.provenance.note ?? '', /纠正 1 条方向相反的边/);
  });

  it('references 方向：当前文献必须始终是 citingWork', async () => {
    const seed = seedIdentity();
    const others = [otherIdentity('10.6/a'), otherIdentity('10.6/b')];
    const provider = createStubProvider({
      id: 'refs',
      label: 'Refs',
      async pages() {
        return {
          ...emptyPage(),
          edges: others.map((other) => orientEdge(seed, 'references', other, createProvenanceStub('refs'))),
        };
      },
    });
    const service = createCitationsService({
      settings: settingsStore([{ id: 'refs' }]),
      http: createFakeHttp(() => ({ body: {} })).client,
      providers: [provider],
    });
    const result = await service.fetchEdges(seed, 'references', BUDGET, createMockJobContext());
    for (const edge of result.value!.edges) {
      assert.equal(workKey(edge.citingWork), workKey(seed));
    }
    assert.deepEqual(
      result.value!.edges.map((edge) => workKey(edge.citedWork)).sort(),
      others.map((other) => workKey(other)).sort(),
    );
  });

  it('Semantic Scholar 把 citingPaper/citedPaper 对调时，整页失败而不是产出反转的边', async () => {
    const { client } = createFakeHttp(() => ({
      body: {
        offset: 0,
        next: null,
        // citations 方向却只给了 citedPaper：典型的方向反转响应。
        data: [{ citedPaper: { paperId: 'wrong', title: 'Wrong side', externalIds: { DOI: '10.3/wrong' } } }],
      },
    }));
    const service = createCitationsService({
      settings: settingsStore([{ id: 'semantic_scholar' }]),
      http: client,
    });
    const result = await service.fetchEdges(seedIdentity(), 'citations', BUDGET, createMockJobContext());
    assert.equal(result.status, 'failed');
    assert.equal(result.value, null);
    assert.equal(result.error?.code, 'invalid_response');
    assert.match(result.error?.message ?? '', /方向反转/);
    assert.match(result.attempts[0]!.error?.message ?? '', /citingPaper/);
  });

  it('Semantic Scholar 正常被引响应：citedWork 是当前文献', async () => {
    const seed = seedIdentity();
    const { client } = createFakeHttp(() => ({
      body: {
        offset: 0,
        next: null,
        data: [
          { citingPaper: { paperId: 'c1', title: 'C1', externalIds: { DOI: '10.31/c1' } } },
          { citingPaper: { paperId: 'c2', title: 'C2', externalIds: { DOI: '10.31/c2' } } },
        ],
      },
    }));
    const service = createCitationsService({
      settings: settingsStore([{ id: 'semantic_scholar' }]),
      http: client,
    });
    const result = await service.fetchEdges(seed, 'citations', BUDGET, createMockJobContext());
    assert.equal(result.status, 'success');
    for (const edge of result.value!.edges) {
      assert.equal(workKey(edge.citedWork), workKey(seed));
      assert.notEqual(workKey(edge.citingWork), workKey(seed));
    }
    assert.deepEqual(
      result.value!.edges.map((edge) => edge.citingWork.doi).sort(),
      ['10.31/c1', '10.31/c2'],
    );
  });
});
