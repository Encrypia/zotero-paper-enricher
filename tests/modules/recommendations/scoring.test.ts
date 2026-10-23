import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Recommendation, RecommendationScoreName } from '../../../src/contracts/recommendations.js';
import { DEFAULT_RECOMMENDATION_WEIGHTS } from '../../../src/contracts/recommendations.js';
import {
  boundedCount,
  describeRecommendation,
  orderRecommendations,
  resolveRecommendationWeights,
  scoreCandidate,
  scorePartValue,
} from '../../../src/modules/recommendations/index.js';
import { makeWork } from './helpers.js';

function scoreToRecommendation(
  title: string,
  inputs: Parameters<typeof scoreCandidate>[0],
): Recommendation {
  const score = scoreCandidate(inputs, { weights: DEFAULT_RECOMMENDATION_WEIGHTS, ifScale: 20 });
  return {
    work: makeWork({ doi: `10.1000/${title}`, title, year: 2020 }),
    rank: 0,
    reasons: [
      {
        kind: 'cited_by_collection_item',
        count: 1,
        relatedItemKeys: ['K1'],
        direction: 'references',
      },
    ],
    scoreParts: score.parts,
    totalScore: score.totalScore,
    algorithmVersion: 'test',
    missingData: score.missingData,
    statusFlags: [],
    coverageNotes: [],
  };
}

describe('五项加权评分', () => {
  it('分项顺序、权重与归一值符合契约，总分等于加权和', () => {
    const score = scoreCandidate(
      {
        collectionLinkRaw: 3,
        keywordMatchCount: 2,
        citedByCount: 9,
        impactFactor: 10,
        topJournal: true,
        journalKnown: true,
      },
      { weights: DEFAULT_RECOMMENDATION_WEIGHTS, ifScale: 20 },
    );

    assert.deepEqual(
      score.parts.map((part) => part.name),
      ['collection_link', 'keyword_match', 'cited_by', 'impact_factor', 'top_journal'],
    );
    assert.deepEqual(
      score.parts.map((part) => part.weight),
      [0.3, 0.2, 0.2, 0.15, 0.15],
    );
    assert.equal(scorePartValue(score.parts, 'collection_link'), 0.75);
    assert.equal(scorePartValue(score.parts, 'impact_factor'), 0.5);
    assert.equal(scorePartValue(score.parts, 'top_journal'), 1);
    const expected =
      0.3 * 0.75 + 0.2 * boundedCount(2) + 0.2 * boundedCount(9) + 0.15 * 0.5 + 0.15 * 1;
    assert.ok(Math.abs(score.totalScore - expected) < 1e-6, `${score.totalScore} vs ${expected}`);
    assert.equal(score.missingData.length, 0, '数据齐全时不应有 missingData');
  });

  it('缺失数据按 0 参与排序并写入 missingData，真实 0 不算缺失', () => {
    const score = scoreCandidate(
      {
        collectionLinkRaw: 1,
        keywordMatchCount: null,
        citedByCount: 0,
        impactFactor: null,
        topJournal: null,
        journalKnown: false,
      },
      { weights: DEFAULT_RECOMMENDATION_WEIGHTS, ifScale: 20 },
    );

    const citedPart = score.parts.find((part) => part.name === 'cited_by');
    assert.equal(citedPart?.rawValue, 0, '被引 0 次是真实值');
    assert.equal(citedPart?.normalizedValue, 0);

    const keywordPart = score.parts.find((part) => part.name === 'keyword_match');
    assert.equal(keywordPart?.normalizedValue, null);
    const ifPart = score.parts.find((part) => part.name === 'impact_factor');
    assert.equal(ifPart?.normalizedValue, null);

    assert.ok(score.missingData.some((item) => item.includes('关键词')));
    assert.ok(score.missingData.some((item) => item.includes('IF')));
    assert.ok(score.missingData.some((item) => item.includes('Top')));
    assert.ok(score.missingData.some((item) => item.includes('期刊身份缺失')));

    const expected = 0.3 * boundedCount(1) + 0.2 * 0 + 0.15 * 0 + 0.15 * 0;
    assert.ok(Math.abs(score.totalScore - expected) < 1e-6);
  });

  it('权重变化会改变排序结果', () => {
    const classicInputs = {
      collectionLinkRaw: 0,
      keywordMatchCount: 0,
      citedByCount: 500,
      impactFactor: 2,
      topJournal: false,
      journalKnown: true,
    };
    const freshInputs = {
      collectionLinkRaw: 1,
      keywordMatchCount: 12,
      citedByCount: 0,
      impactFactor: 18,
      topJournal: true,
      journalKnown: true,
    };
    const defaults: Record<RecommendationScoreName, number> = { ...DEFAULT_RECOMMENDATION_WEIGHTS };
    const citedOnly: Record<RecommendationScoreName, number> = {
      collection_link: 0,
      keyword_match: 0,
      cited_by: 1,
      impact_factor: 0,
      top_journal: 0,
    };

    const build = (inputs: typeof classicInputs, weights: Record<RecommendationScoreName, number>, title: string): Recommendation => {
      const score = scoreCandidate(inputs, { weights, ifScale: 20 });
      return {
        work: makeWork({ doi: `10.1000/${title}`, title, year: 2020 }),
        rank: 0,
        reasons: [],
        scoreParts: score.parts,
        totalScore: score.totalScore,
        algorithmVersion: 'test',
        missingData: score.missingData,
        statusFlags: [],
        coverageNotes: [],
      };
    };

    const defaultOrder = orderRecommendations([
      build(classicInputs, defaults, 'classic'),
      build(freshInputs, defaults, 'fresh'),
    ]).map((item) => item.work.title);
    assert.deepEqual(defaultOrder, ['fresh', 'classic'], '默认权重下高 IF + Top + 连接的论文优先');

    const citedOnlyOrder = orderRecommendations([
      build(classicInputs, citedOnly, 'classic'),
      build(freshInputs, citedOnly, 'fresh'),
    ]).map((item) => item.work.title);
    assert.deepEqual(citedOnlyOrder, ['classic', 'fresh'], '只按被引加权时经典文献应排前面');
  });
});

describe('排序可复现', () => {
  it('相同输入的不同插入顺序得到相同序列', () => {
    const a = scoreToRecommendation('alpha', {
      collectionLinkRaw: 2,
      keywordMatchCount: 3,
      citedByCount: 10,
      impactFactor: 5,
      topJournal: false,
      journalKnown: true,
    });
    const b = scoreToRecommendation('beta', {
      collectionLinkRaw: 2,
      keywordMatchCount: 3,
      citedByCount: 10,
      impactFactor: 5,
      topJournal: false,
      journalKnown: true,
    });
    const c = scoreToRecommendation('gamma', {
      collectionLinkRaw: 0,
      keywordMatchCount: 0,
      citedByCount: 1,
      impactFactor: 1,
      topJournal: null,
      journalKnown: true,
    });

    const first = orderRecommendations([a, b, c]).map((item) => item.work.title);
    const second = orderRecommendations([c, b, a]).map((item) => item.work.title);
    assert.deepEqual(first, second);
    assert.deepEqual(first, ['alpha', 'beta', 'gamma'], '分数相同时按身份键字典序稳定');
  });
});

describe('权重校验', () => {
  it('未给出的权重使用契约默认值', () => {
    assert.deepEqual(resolveRecommendationWeights(), { ...DEFAULT_RECOMMENDATION_WEIGHTS });
  });

  it('权重之和不为 1 时直接拒绝，避免不可比排序', () => {
    assert.throws(
      () => resolveRecommendationWeights({ cited_by: 0.5 }),
      /权重之和必须为 1/,
    );
  });

  it('允许用户给出的五项权重和为 1', () => {
    const weights: Record<RecommendationScoreName, number> = {
      collection_link: 0.4,
      keyword_match: 0.2,
      cited_by: 0.2,
      impact_factor: 0.1,
      top_journal: 0.1,
    };
    assert.deepEqual(resolveRecommendationWeights(weights), weights);
  });
});

describe('解释只使用已计算事实', () => {
  it('说明里的数字与理由、分项、缺失项一致', () => {
    const recommendation = scoreToRecommendation('explained', {
      collectionLinkRaw: 1,
      keywordMatchCount: null,
      citedByCount: null,
      impactFactor: null,
      topJournal: null,
      journalKnown: false,
    });
    recommendation.reasons.push({
      kind: 'co_cited',
      count: 3,
      relatedItemKeys: ['K1'],
      direction: null,
    });
    const text = describeRecommendation(recommendation);
    assert.match(text, /被收藏夹内 1 篇文献引用/);
    assert.match(text, /共同被引 3 次/);
    assert.match(text, /IF 缺失（按 0 计）/);
    assert.match(text, /数据缺口：/);
  });
});
