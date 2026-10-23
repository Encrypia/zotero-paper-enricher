import type { Evidence } from './evidence.js';
import type { WorkIdentity } from './identity.js';
import type { Provenance } from './provenance.js';
import type { ProviderAttempt, ProviderResult } from './results.js';

/**
 * 摘要种类。原文摘要、译文与 AI 总结必须分开存放，不得互相覆盖：
 * abstractNote 只保存原文摘要，译文与 AI 总结作为独立记录。
 */
export type AbstractKind = 'original' | 'translation' | 'ai_summary';

/** 写入 abstractNote 的最低字符数（沿用 0.1.6 的 40 字符阈值）。 */
export const MIN_ABSTRACT_CHARACTERS = 40;

/** 从 PDF 抽取原文摘要的长度区间；区间外的结果视为边界不可靠。 */
export const PDF_ABSTRACT_MIN_CHARACTERS = 80;
export const PDF_ABSTRACT_MAX_CHARACTERS = 12000;

export interface AbstractCandidate {
  identity: WorkIdentity;
  kind: AbstractKind;
  text: string;
  provenance: Provenance;
  evidence: Evidence[];
  /** 需要人工复核（例如仅题名匹配、结束边界不明确）。 */
  needsReview: boolean;
  reviewReason: string | null;
  /** 每次来源尝试的记录，包含失败与未收录。 */
  attempts: ProviderAttempt[];
}

export type AbstractResult = ProviderResult<AbstractCandidate>;

export function createAbstractCandidate(
  patch: Omit<AbstractCandidate, 'kind' | 'needsReview' | 'reviewReason' | 'attempts' | 'evidence'> &
    Partial<Pick<AbstractCandidate, 'kind' | 'needsReview' | 'reviewReason' | 'attempts' | 'evidence'>>,
): AbstractCandidate {
  return {
    ...patch,
    kind: patch.kind ?? 'original',
    evidence: patch.evidence ?? [],
    needsReview: patch.needsReview ?? false,
    reviewReason: patch.reviewReason ?? null,
    attempts: patch.attempts ?? [],
  };
}

/**
 * 是否允许把候选摘要写入 abstractNote：只填空值，且正文达到最低长度。
 * 已有摘要一律保留，由 storage 在写入前再次核对。
 */
export function shouldWriteAbstract(currentValue: string | null, candidate: string): boolean {
  const current = String(currentValue ?? '').trim();
  return current.length === 0 && candidate.trim().length >= MIN_ABSTRACT_CHARACTERS;
}
