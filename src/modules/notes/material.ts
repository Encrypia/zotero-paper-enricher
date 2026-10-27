import type { AiMaterialInput } from '../../contracts/ai.js';
import type { MaterialCoverage, PaperMaterial } from '../../contracts/material.js';
import { ABSTRACT_EVIDENCE_ID, AUTHOR_KEYWORDS_EVIDENCE_ID, NOTE_PROMPT_OVERHEAD_TOKENS } from './types.js';

export interface ResolvedNoteMaterial {
  materials: AiMaterialInput[];
  /** 允许出现在 evidenceRefs 中的全部 id。 */
  evidenceIds: string[];
  /** 仅摘要材料的证据 id；abstractOnly 时 evidenceRefs 只能引用这些。 */
  abstractOnlyEvidenceIds: string[];
  coverage: MaterialCoverage;
  abstractOnly: boolean;
  usedFulltext: boolean;
  totalCharacters: number;
  estimatedInputTokens: number;
  materialHash: string;
  /** 供界面显示本次使用的作者关键词。 */
  authorKeywords: string[];
  /** 供数值比对与作者论述定位使用的归一化正文。 */
  corpus: string;
  warnings: string[];
}

/** 与 ai 模块一致的粗略估算：ASCII 4 字符 1 token，非 ASCII 1 字符 1 token。 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 128) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4) + other;
}

/** 非加密稳定哈希（两路 FNV-1a），只在材料未提供哈希时兜底使用。 */
export function localStableHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x10001fff;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (h2 + code) >>> 0;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}${text.length.toString(16)}`;
}

function nonEmptyText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * 解析送入模型的材料。
 *
 * 规则：
 * - 默认只用摘要；全文必须由调用方显式要求（用户勾选）；
 * - 材料不足时返回 null，由调用方给出 not_found，而不是发送空材料；
 * - 作者关键词优先取 `PaperMaterial.authorKeywords`（v1.1.2），没有就不额外注入；
 * - 不做任何截断：超上下文由调用方拒绝。
 */
export function resolveNoteMaterial(material: PaperMaterial, useFulltext: boolean): ResolvedNoteMaterial | null {
  const abstractText = nonEmptyText(material.abstractText);
  const title = nonEmptyText(material.identity.title);
  const withTitle = (text: string): string => title ? `论文标题：${title}\n\n${text}` : text;
  const fragments = material.locatedText?.fragments ?? [];
  const usableFragments = fragments.filter((fragment) => nonEmptyText(fragment.text) !== null && fragment.fragmentId.trim());
  const warnings: string[] = [];
  const hasFulltext = material.hasFulltext && usableFragments.length > 0;
  const authorKeywords = normalizeAuthorKeywords(material.authorKeywords);
  const keywordMaterial: AiMaterialInput | null = authorKeywords.length
    ? {
      materialId: AUTHOR_KEYWORDS_EVIDENCE_ID,
      kind: 'abstract',
      text: `作者关键词：${authorKeywords.join('；')}`,
    }
    : null;

  const withKeywords = (materials: AiMaterialInput[]): AiMaterialInput[] =>
    keywordMaterial ? [keywordMaterial, ...materials] : materials;

  if (useFulltext && hasFulltext) {
    const materials = withKeywords(
      usableFragments.map((fragment) => ({
        materialId: fragment.fragmentId,
        kind: 'fulltext',
        text: withTitle(fragment.text.trim()),
      })),
    );
    const evidenceIds = [...new Set(materials.map((item) => item.materialId))];
    const corpus = materials.map((item) => item.text).join('\n');
    return {
      materials,
      evidenceIds,
      abstractOnlyEvidenceIds: keywordMaterial ? [AUTHOR_KEYWORDS_EVIDENCE_ID] : [],
      coverage: 'fulltext',
      abstractOnly: false,
      usedFulltext: true,
      authorKeywords,
      totalCharacters: materials.reduce((sum, item) => sum + item.text.length, 0),
      estimatedInputTokens: estimateInputTokens(materials),
      materialHash: resolveMaterialHash(material, corpus),
      corpus,
      warnings,
    };
  }

  if (useFulltext && !hasFulltext) {
    warnings.push('没有可用的全文片段，已回退为仅使用摘要。');
  } else if (!useFulltext && hasFulltext) {
    warnings.push('默认只使用摘要生成简记；使用全文需显式勾选，会消耗大量 token、可能超出上下文。');
  }

  if (abstractText === null) return null;

  const materials = withKeywords([{ materialId: ABSTRACT_EVIDENCE_ID, kind: 'abstract', text: withTitle(abstractText) }]);
  const evidenceIds = [ABSTRACT_EVIDENCE_ID, ...(keywordMaterial ? [AUTHOR_KEYWORDS_EVIDENCE_ID] : [])];
  const corpus = materials.map((item) => item.text).join('\n');
  return {
    materials,
    evidenceIds,
    abstractOnlyEvidenceIds: evidenceIds,
    coverage: 'abstract_only',
    abstractOnly: true,
    usedFulltext: false,
    authorKeywords,
    totalCharacters: materials.reduce((sum, item) => sum + item.text.length, 0),
    estimatedInputTokens: estimateInputTokens(materials),
    materialHash: resolveMaterialHash(material, corpus),
    corpus,
    warnings,
  };
}

/** 作者关键词去空、去重、限量；缺失时返回空数组（不额外注入）。 */
function normalizeAuthorKeywords(value: readonly string[] | undefined): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const entry of value) {
    const text = typeof entry === 'string' ? entry.replace(/[\s\u3000]+/g, ' ').trim() : '';
    if (!text || result.includes(text)) continue;
    result.push(text);
    if (result.length >= 20) break;
  }
  return result;
}

function resolveMaterialHash(material: PaperMaterial, usedText: string): string {
  const provided = material.materialHash?.trim();
  if (provided) return provided;
  return localStableHash(`${material.identity.doi ?? ''}\n${usedText}`);
}

export function estimateInputTokens(materials: readonly AiMaterialInput[]): number {
  return materials.reduce((sum, item) => sum + estimateTokens(item.text), 0) + NOTE_PROMPT_OVERHEAD_TOKENS;
}

export interface BudgetInput {
  materials: readonly AiMaterialInput[];
  contextLimitTokens: number | null;
  maxInputCharacters: number | null;
  maxOutputTokens: number;
}

export interface BudgetDetail {
  ok: boolean;
  totalCharacters: number;
  estimatedInputTokens: number;
  /** 超限说明；通过时为 null。 */
  message: string | null;
}

/**
 * 发送前预算检查：超限一律拒绝，绝不自动截断材料。
 * 与 ai 模块的预算规则一致，避免把必然失败的请求发出去。
 */
export function evaluateNoteBudget(input: BudgetInput): BudgetDetail {
  const totalCharacters = input.materials.reduce((sum, item) => sum + item.text.length, 0);
  const estimatedInputTokens = estimateInputTokens(input.materials);

  if (input.contextLimitTokens !== null) {
    const available = input.contextLimitTokens - input.maxOutputTokens;
    if (available <= 0) {
      return {
        ok: false,
        totalCharacters,
        estimatedInputTokens,
        message: `输出预留 ${input.maxOutputTokens} token 已占满上下文上限 ${input.contextLimitTokens}，无法发送；本模块不会自动截断材料`,
      };
    }
    if (estimatedInputTokens > available) {
      return {
        ok: false,
        totalCharacters,
        estimatedInputTokens,
        message: `材料估算 ${estimatedInputTokens} token 超过可用上限 ${available}（上下文 ${input.contextLimitTokens}，预留输出 ${input.maxOutputTokens}）；请减少材料或改用仅摘要，本模块不会自动截断`,
      };
    }
  }

  if (input.maxInputCharacters !== null && totalCharacters > input.maxInputCharacters) {
    return {
      ok: false,
      totalCharacters,
      estimatedInputTokens,
      message: `材料 ${totalCharacters} 字符超过单次上限 ${input.maxInputCharacters}；请减少材料，本模块不会自动截断`,
    };
  }

  return { ok: true, totalCharacters, estimatedInputTokens, message: null };
}
