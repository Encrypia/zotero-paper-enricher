import type {
  Recommendation,
  RecommendationReasonFact,
  RecommendationScoreName,
} from '../../contracts/recommendations.js';
import { SCORE_NAME_LABELS, SCORE_NAME_ORDER } from './scoring.js';
import { REASON_ORDER } from './types.js';

/**
 * 推荐理由文案。
 *
 * 只把已计算的事实翻译成中文；不调用 AI、不补任何图中不存在的数字。
 * AI 简记如需解释推荐，应把这里输出的句子作为输入材料，而不是让模型自己数引用次数。
 */
export function describeReasonFact(fact: RecommendationReasonFact): string {
  const count = fact.count ?? 0;
  switch (fact.kind) {
    case 'cited_by_collection_item':
      return fact.direction === 'citations'
        ? `它引用了选中 ${count} 篇文献`
        : `被选中 ${count} 篇文献引用`;
    case 'co_cited':
      return `与选中文献共同被引 ${count} 次（按引用它的来源文献计）`;
    case 'shares_references':
      return `与选中文献共享 ${count} 篇参考文献`;
    case 'topic_overlap':
      return `命中所选文献关键词索引中的 ${count} 个术语`;
    case 'method_overlap':
      return `方法术语命中 ${count} 个`;
    case 'high_cumulative_citations':
      return `累计高被引（${count}次，门槛100次）`;
    case 'high_recent_citations':
      return `近期高被引（${fact.years?.join('、') ?? '最近两个完整年份'}年均${count}次，门槛20次/年）`;
    case 'top_journal':
      return '🔥Top期刊';
  }
}

export function describeReasons(reasons: readonly RecommendationReasonFact[]): string[] {
  const order = (kind: RecommendationReasonFact['kind']): number => {
    const index = REASON_ORDER.indexOf(kind);
    return index < 0 ? REASON_ORDER.length : index;
  };
  return [...reasons]
    .sort((left, right) => order(left.kind) - order(right.kind))
    .map((reason) => describeReasonFact(reason));
}

function formatScoreValue(name: RecommendationScoreName, score: Recommendation): string {
  const part = score.scoreParts.find((entry) => entry.name === name);
  if (!part) return '—';
  const label = SCORE_NAME_LABELS[name];
  if (part.normalizedValue === null) return `${label} 缺失（按 0 计）`;
  const raw = part.rawValue === null ? '—' : String(part.rawValue);
  return `${label} ${raw}（归一 ${part.normalizedValue.toFixed(3)}，权重 ${part.weight}）`;
}

/** 一句话可读说明：理由 + 分项 + 数据缺口。数字全部来自推荐对象本身。 */
export function describeRecommendation(recommendation: Recommendation): string {
  const title = recommendation.work.title ?? recommendation.work.doi ?? '（无题名）';
  const reasons = describeReasons(recommendation.reasons);
  const reasonText = reasons.length ? reasons.join('；') : '仅由选题相似度与指标排序，无引文连接';
  const parts = SCORE_NAME_ORDER.map((name) => formatScoreValue(name, recommendation)).join('；');
  const missing = recommendation.missingData.length
    ? `数据缺口：${recommendation.missingData.join('；')}`
    : '数据缺口：无';
  return `${title}：${reasonText}。${parts}。${missing}。`;
}

/** 供界面直接展示的简短标签（不含数字推断）。 */
export function recommendationBadges(recommendation: Recommendation): string[] {
  const badges: string[] = [];
  for (const flag of recommendation.statusFlags) {
    if (flag === 'in_other_collection') badges.push('在其他收藏夹');
    else if (flag === 'read') badges.push('已读');
    else if (flag === 'to_read') badges.push('稍后读');
    else if (flag === 'ignored') badges.push('已忽略');
  }
  if (recommendation.work.item) badges.push('已在文库');
  else badges.push('不在文库');
  return badges;
}
