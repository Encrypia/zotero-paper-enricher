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

/**
 * 关键词候选：作者关键词来自 OpenAlex 与 Europe PMC，只用于补写条目标签。
 *
 * 与摘要分开查询：摘要只填空值，而关键词往往在已有摘要的条目上依然缺失。
 */
export interface KeywordCandidate {
  /** 去重后的作者关键词（保留原始大小写，按出现顺序）。 */
  keywords: string[];
  /** MeSH 主题词；与作者关键词语义不同，单独返回。 */
  meshTerms: string[];
  provenance: Provenance;
  attempts: ProviderAttempt[];
}

export type KeywordResult = ProviderResult<KeywordCandidate>;

/** 关键词标签前缀：`kw:` 作者关键词，`mesh:` MeSH 主题词。 */
export const KEYWORD_TAG_PREFIX = 'kw:';
export const MESH_TAG_PREFIX = 'mesh:';

/**
 * 插件写入用的完整标签名。
 *
 * `storage.writeTags` 会校验命名空间（默认 `pe/`），传裸 `kw:` 会被直接拒绝、
 * 一个标签都写不进去，所以调用方必须给出带命名空间的完整值。
 */
export function keywordTagOf(term: string): string {
  return `pe/${KEYWORD_TAG_PREFIX}${term.trim()}`;
}

/** 条目里已有的关键词标签值（去掉 `pe/` 与 `kw:` 前缀）。 */
export function keywordTagsOf(tags: readonly { tag: string }[]): string[] {
  return tags
    .map(entry => entry.tag)
    .filter(tag => tag.startsWith(`pe/${KEYWORD_TAG_PREFIX}`) || tag.startsWith(KEYWORD_TAG_PREFIX))
    .map(tag => tag.replace(/^pe\//, '').slice(KEYWORD_TAG_PREFIX.length).trim())
    .filter(Boolean);
}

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
