import type {
  Recommendation,
  RecommendationReasonFact,
  RecommendationScoreName,
  RecommendationScorePart,
} from '../../contracts/recommendations.js';
import { DEFAULT_RECOMMENDATION_WEIGHTS, validateRecommendationWeights } from '../../contracts/recommendations.js';
import { collectionLinkStrength } from './graph.js';
import type { RecommendationWeights } from './types.js';
import { workKeyOrTitle } from './work-key.js';
import type { citationInfluence } from './citation-influence.js';

/** 分项固定顺序：与契约 `DEFAULT_RECOMMENDATION_WEIGHTS` 的键一致。 */
export const SCORE_NAME_ORDER: readonly RecommendationScoreName[] = [
  'collection_link',
  'keyword_match',
  'cited_by',
  'impact_factor',
  'top_journal',
];

export const SCORE_NAME_LABELS: Readonly<Record<RecommendationScoreName, string>> = {
  collection_link: '收藏夹内连接',
  keyword_match: '关键词匹配',
  cited_by: '被引次数',
  impact_factor: '期刊 IF',
  top_journal: 'Top 期刊',
};

export interface ScoreInputs {
  citationInfluence?: ReturnType<typeof citationInfluence>;
  citationSource?: string | null;
  annualCitationSource?: string | null;
  /** 收藏夹内连接强度（直接引用 1.0 / 共同被引 0.5 / 共享参考文献 0.3）。 */
  collectionLinkRaw: number;
  /** 命中收藏夹关键词索引的术语数；索引不可用为 null。 */
  keywordMatchCount: number | null;
  /** 引文图给出的被引次数（单来源）；未知为 null。 */
  citedByCount: number | null;
  /** 期刊 IF 数值；缺失为 null。 */
  impactFactor: number | null;
  /** Top 期刊资格；未知为 null。 */
  topJournal: boolean | null;
  /** 是否有可用于查询指标的期刊身份。 */
  journalKnown: boolean;
}

export interface ScoreOptions {
  weights: RecommendationWeights;
  ifScale: number;
  /** 单项缺失时覆盖默认文案（例如区分「来源未返回」与「来源不可用」）。 */
  missingOverrides?: Partial<Record<RecommendationScoreName, string>>;
}

export interface ScoreOutcome {
  parts: RecommendationScorePart[];
  totalScore: number;
  missingData: string[];
}

/** 计数归一：x / (1 + x)，把任意非负计数压到 [0,1)，且与候选池大小无关。 */
export function boundedCount(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value / (1 + value);
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/** 保留 6 位小数，保证相同输入得到逐位相同的排序分数。 */
export function roundScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1e6) / 1e6;
}

function defaultMissingMessage(
  name: RecommendationScoreName,
  journalKnown: boolean,
): string {
  switch (name) {
    case 'keyword_match':
      return '关键词索引不可用，关键词匹配按 0 计';
    case 'cited_by':
      return '被引次数未知，按 0 计';
    case 'impact_factor':
      return journalKnown ? 'IF 未知，按 0 计' : '期刊身份缺失，未查询 IF，按 0 计';
    case 'top_journal':
      return journalKnown ? 'Top 期刊资格未知，按 0 计' : '期刊身份缺失，未查询 Top 资格，按 0 计';
    case 'collection_link':
      return '收藏夹内连接未知，按 0 计';
  }
}

/**
 * 五项加权评分。
 *
 * 缺失数据按 0 参与计算，同时写入 `missingData`，界面据此标注「IF 未知」等，
 * 避免用户把「数据缺失」误读成「论文质量差」。真实 0（例如被引 0 次）不算缺失。
 */
export function scoreCandidate(inputs: ScoreInputs, options: ScoreOptions): ScoreOutcome {
  const weights = options.weights;
  const ifScale = Number.isFinite(options.ifScale) && options.ifScale > 0 ? options.ifScale : 20;
  const parts: RecommendationScorePart[] = [];
  const missingData: string[] = [];

  const addPart = (
    name: RecommendationScoreName,
    rawValue: number | null,
    normalizedValue: number | null,
    extraMissing: string[] = [],
  ): void => {
    parts.push({
      name,
      weight: weights[name],
      rawValue,
      normalizedValue,
    });
    if (normalizedValue === null) {
      missingData.push(options.missingOverrides?.[name] ?? defaultMissingMessage(name, inputs.journalKnown));
    }
    for (const message of extraMissing) missingData.push(message);
  };

  const linkRaw = Number.isFinite(inputs.collectionLinkRaw) ? Math.max(0, inputs.collectionLinkRaw) : 0;
  addPart('collection_link', linkRaw, boundedCount(linkRaw));

  if (inputs.keywordMatchCount === null) {
    addPart('keyword_match', null, null);
  } else {
    const keywordRaw = Math.max(0, inputs.keywordMatchCount);
    addPart('keyword_match', keywordRaw, boundedCount(keywordRaw));
  }

  if (inputs.citationInfluence) {
    const impact = inputs.citationInfluence;
    addPart('cited_by', inputs.citedByCount, impact.normalizedValue, impact.missingData);
    parts[parts.length - 1]!.components = [
      { name: 'cumulative', share: 0.4, rawValue: inputs.citedByCount, normalizedValue: impact.cumulative, source: inputs.citationSource ?? null },
      { name: 'recent', share: 0.6, rawValue: impact.recentAverage, normalizedValue: impact.recent, source: inputs.annualCitationSource ?? null, years: impact.years },
    ];
  } else if (inputs.citedByCount === null) {
    addPart('cited_by', null, null);
  } else {
    const citedRaw = Math.max(0, inputs.citedByCount);
    addPart('cited_by', citedRaw, boundedCount(citedRaw));
  }

  if (inputs.impactFactor === null) {
    addPart('impact_factor', null, null);
  } else {
    const factor = inputs.impactFactor;
    addPart('impact_factor', factor, clamp01(factor / ifScale));
  }

  if (inputs.topJournal === null) {
    addPart('top_journal', null, null);
  } else {
    addPart('top_journal', inputs.topJournal ? 1 : 0, inputs.topJournal ? 1 : 0);
  }

  let total = 0;
  for (const part of parts) {
    total += part.weight * (part.normalizedValue ?? 0);
  }

  return { parts, totalScore: roundScore(total), missingData };
}

/** 分项查询（缺项返回 null）。 */
export function scorePartValue(
  parts: readonly RecommendationScorePart[],
  name: RecommendationScoreName,
): number | null {
  const part = parts.find((entry) => entry.name === name);
  return part ? part.normalizedValue : null;
}

function collectionLinkOf(recommendation: Recommendation): number {
  const part = recommendation.scoreParts.find((entry) => entry.name === 'collection_link');
  return part?.rawValue ?? 0;
}

/**
 * 可复现排序。
 *
 * 依次比较：总分（缺失按 0）→ 收藏夹内连接强度 → 年份（新论文优先，未知最后）→ 身份键字典序。
 * 所有比较量都来自输入，不含时间、随机数或对象插入顺序，因此相同输入与权重必然得到相同顺序。
 */
export function orderRecommendations(items: readonly Recommendation[]): Recommendation[] {
  return [...items].sort((left, right) => {
    const scoreDiff = (right.totalScore ?? 0) - (left.totalScore ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    const linkDiff = collectionLinkOf(right) - collectionLinkOf(left);
    if (linkDiff !== 0) return linkDiff;
    const yearDiff = (right.work.year ?? -1) - (left.work.year ?? -1);
    if (yearDiff !== 0) return yearDiff;
    const leftKey = workKeyOrTitle(left.work);
    const rightKey = workKeyOrTitle(right.work);
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
}

/**
 * 权重解析：配置缺省时复用契约默认权重；给了就必须五项齐全且和为 1。
 * 权重非法会让排序不可比，因此直接抛出，而不是静默降级。
 */
export function resolveRecommendationWeights(
  patch?: Partial<Record<RecommendationScoreName, number>>,
): RecommendationWeights {
  if (!patch) return { ...DEFAULT_RECOMMENDATION_WEIGHTS };
  const merged: Record<RecommendationScoreName, number> = { ...DEFAULT_RECOMMENDATION_WEIGHTS };
  for (const name of SCORE_NAME_ORDER) {
    const value = patch[name];
    if (value !== undefined) merged[name] = value;
  }
  const issues = validateRecommendationWeights(merged);
  if (issues.length) throw new TypeError(`推荐权重无效：${issues.join('；')}`);
  return merged;
}

/** 便于界面与测试直接读取连接强度。 */
export function recommendationLinkStrength(reasons: readonly RecommendationReasonFact[]): number {
  return collectionLinkStrength(reasons);
}
