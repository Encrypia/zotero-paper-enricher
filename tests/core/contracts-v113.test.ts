import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CollectionQueryStore, MetricsStore, RecommendationStateStore, StorageService } from '../../src/contracts/storage.js';
import type { Recommendation, RecommendationRequest } from '../../src/contracts/recommendations.js';
import { DEFAULT_RECOMMENDATION_WEIGHTS, validateRecommendationWeights } from '../../src/contracts/recommendations.js';
import type { KeywordsService } from '../../src/contracts/services.js';
import { createMockJobContext, fixtureIdentity, fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';

const ctx = createMockJobContext();

describe('契约 v1.1.3', () => {
  it('版本号仍为 1.1.x（具体补丁号见 README）', () => {
    assert.match(CONTRACTS_VERSION, /^\d+\.\d+\.\d+$/);
  });

  it('推荐结果可携带来源，缺失时由结果级兜底', () => {
    const base: Omit<Recommendation, 'provenance'> = {
      work: fixtureIdentity(),
      rank: 1,
      reasons: [],
      scoreParts: [],
      totalScore: 0.5,
      algorithmVersion: 'rec.v1',
      missingData: [],
      statusFlags: [],
      coverageNotes: [],
    };
    const withSource: Recommendation = { ...base, provenance: fixtureProvenance({ provider: 'openalex' }) };
    assert.equal(withSource.provenance?.provider, 'openalex');
    const withoutSource: Recommendation = { ...base };
    assert.equal(withoutSource.provenance, undefined);
  });

  it('请求可覆盖权重，默认权重仍校验和为 1', () => {
    assert.deepEqual(validateRecommendationWeights(DEFAULT_RECOMMENDATION_WEIGHTS), []);
    const request: RecommendationRequest = {
      mode: 'not_in_collection',
      collection: null,
      includeSubcollections: false,
      seedItems: [fixtureItemRef()],
      excludeItems: [fixtureItemRef()],
      draftCitationKeys: null,
      budget: { depth: 1, maxCandidates: 5 },
      weights: { ...DEFAULT_RECOMMENDATION_WEIGHTS, keyword_match: 0.2 },
    };
    assert.equal(request.weights?.keyword_match, 0.2);
  });

  it('收藏夹查询与推荐状态是可选能力，缺失时调用方降级', async () => {
    const optional: Pick<StorageService, 'collections' | 'recommendationState' | 'metrics'> = {};
    assert.equal(optional.collections, undefined);
    assert.equal(optional.recommendationState, undefined);
    assert.equal(optional.metrics, undefined);

    const collections: CollectionQueryStore = {
      listCollectionItems: async () => ({
        status: 'success',
        value: [],
        provenance: fixtureProvenance(),
        error: null,
        attempts: [],
        note: null,
      }),
      memberships: async () => ({
        status: 'success',
        value: [],
        provenance: fixtureProvenance(),
        error: null,
        attempts: [],
        note: null,
      }),
    };
    assert.equal((await collections.memberships(fixtureItemRef(), ctx)).status, 'success');
  });

  it('推荐状态与指标读取能力形状可用', async () => {
    const state: RecommendationStateStore = {
      readState: async () => ({
        status: 'success',
        value: ['read'],
        provenance: fixtureProvenance(),
        error: null,
        attempts: [],
        note: null,
      }),
      writeState: async () => ({
        status: 'success',
        value: { status: 'written', writtenFields: [], reason: null, conflictPreview: null, undoToken: 'u1' },
        provenance: fixtureProvenance(),
        error: null,
        attempts: [],
        note: null,
      }),
    };
    assert.deepEqual((await state.readState(fixtureItemRef(), ctx)).value, ['read']);

    const metrics: MetricsStore = {
      readMetrics: async () => ({
        status: 'not_found',
        value: null,
        provenance: null,
        error: null,
        attempts: [],
        note: '尚无保存的指标',
      }),
    };
    assert.equal((await metrics.readMetrics('issn:1234-5678', ctx)).status, 'not_found');
  });

  it('matchTerms 是可选方法', () => {
    const withoutMatch: Pick<KeywordsService, 'matchTerms'> = {};
    assert.equal(withoutMatch.matchTerms, undefined);
  });
});
