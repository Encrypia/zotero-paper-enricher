import { createAiUsage, type AiUsage } from '../../contracts/ai.js';
import type { AiPricing } from './types.js';

/** 用量只接受服务明确返回的数字；缺失（或类型不对）一律 null，不用 0 冒充。 */
export function extractUsage(raw: unknown): AiUsage {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return createAiUsage();
  const record = raw as Record<string, unknown>;
  const pick = (keys: readonly string[]): number | null => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
    return null;
  };
  return createAiUsage({
    inputTokens: pick(['prompt_tokens', 'input_tokens']),
    outputTokens: pick(['completion_tokens', 'output_tokens']),
  });
}

/** 只有配置了可信单价且两个 token 数都已知时才估算费用。 */
export function applyPricing(usage: AiUsage, pricing: AiPricing | null): AiUsage {
  const base = createAiUsage({ inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
  if (!pricing || usage.inputTokens === null || usage.outputTokens === null) return base;
  const cost = (usage.inputTokens / 1000) * pricing.inputPer1kTokens + (usage.outputTokens / 1000) * pricing.outputPer1kTokens;
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    estimatedCost: Math.round(cost * 1_000_000) / 1_000_000,
    currency: pricing.currency,
  };
}

/** 批量汇总：任一条目缺少用量就返回 null，避免把未知当成 0。 */
export function sumUsage(usages: readonly AiUsage[]): AiUsage {
  if (!usages.length) return createAiUsage();
  const sumOrNull = (pick: (usage: AiUsage) => number | null): number | null => {
    const values = usages.map(pick);
    if (values.some((value) => value === null)) return null;
    return values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  };
  const currencies = usages.map((usage) => usage.currency);
  const sameCurrency = currencies.every((currency) => currency !== null && currency === currencies[0]);
  return {
    inputTokens: sumOrNull((usage) => usage.inputTokens),
    outputTokens: sumOrNull((usage) => usage.outputTokens),
    estimatedCost: sameCurrency ? sumOrNull((usage) => usage.estimatedCost) : null,
    currency: sameCurrency ? currencies[0] ?? null : null,
  };
}
