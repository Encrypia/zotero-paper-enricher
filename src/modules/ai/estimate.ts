import type { AiMaterialInput, AiProviderConfig } from '../../contracts/ai.js';
import {
  AI_DEFAULT_MAX_INPUT_CHARACTERS,
  AI_DEFAULT_RESERVED_OUTPUT_TOKENS,
  AI_PROMPT_OVERHEAD_TOKENS,
} from './config.js';

/**
 * 粗略 token 估算：ASCII 按 4 字符 1 token，非 ASCII（中日文等）按 1 字符 1 token。
 *
 * 没有内置分词器，因此这只是预算估算，不用于计费；真实用量以服务返回为准。
 */
export function estimateTextTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 128) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4) + other;
}

export function totalCharacters(materials: readonly AiMaterialInput[]): number {
  return materials.reduce((sum, material) => sum + material.text.length, 0);
}

export function estimateInputTokens(materials: readonly AiMaterialInput[]): number {
  const body = materials.reduce((sum, material) => sum + estimateTextTokens(material.text), 0);
  return body + AI_PROMPT_OVERHEAD_TOKENS;
}

export interface InputBudgetInput {
  config: AiProviderConfig;
  materials: readonly AiMaterialInput[];
  maxOutputTokens: number | null;
  maxInputCharacters: number | null;
}

export interface InputBudgetDetail {
  ok: boolean;
  characters: number;
  estimatedInputTokens: number;
  limitKind: 'characters' | 'tokens';
  limit: number;
  used: number;
  /** 超出预算时给出可直接展示的说明；通过时为 null。 */
  message: string | null;
}

/**
 * 发送前预算检查。
 *
 * 规则（D1）：超限一律拒绝，绝不自动截断材料。
 * - 配置了 contextLimitTokens：按估算 token 比较（为输出预留 maxOutputTokens）；
 * - 未配置上下文上限：用字符上限兜底，并同时尊重调用方给的 maxInputCharacters。
 */
export function evaluateInputBudget(input: InputBudgetInput): InputBudgetDetail {
  const characters = totalCharacters(input.materials);
  const estimated = estimateInputTokens(input.materials);
  const requestLimit = input.maxInputCharacters;

  if (input.config.contextLimitTokens !== null) {
    const reserved = input.maxOutputTokens ?? AI_DEFAULT_RESERVED_OUTPUT_TOKENS;
    const available = input.config.contextLimitTokens - reserved;
    if (available <= 0) {
      return {
        ok: false,
        characters,
        estimatedInputTokens: estimated,
        limitKind: 'tokens',
        limit: 0,
        used: estimated,
        message: `输出预留 ${reserved} token 已占满上下文上限 ${input.config.contextLimitTokens}，无法发送`,
      };
    }
    if (estimated > available) {
      return {
        ok: false,
        characters,
        estimatedInputTokens: estimated,
        limitKind: 'tokens',
        limit: available,
        used: estimated,
        message: `材料估算 ${estimated} token 超过可用上限 ${available}（上下文 ${input.config.contextLimitTokens}，预留输出 ${reserved}）；请减少材料，本模块不会自动截断`,
      };
    }
    if (requestLimit !== null && characters > requestLimit) {
      return {
        ok: false,
        characters,
        estimatedInputTokens: estimated,
        limitKind: 'characters',
        limit: requestLimit,
        used: characters,
        message: `材料 ${characters} 字符超过调用方预算 ${requestLimit}；请减少材料，本模块不会自动截断`,
      };
    }
    return {
      ok: true,
      characters,
      estimatedInputTokens: estimated,
      limitKind: 'tokens',
      limit: available,
      used: estimated,
      message: null,
    };
  }

  const ceiling = Math.min(
    requestLimit ?? AI_DEFAULT_MAX_INPUT_CHARACTERS,
    AI_DEFAULT_MAX_INPUT_CHARACTERS,
  );
  if (characters > ceiling) {
    return {
      ok: false,
      characters,
      estimatedInputTokens: estimated,
      limitKind: 'characters',
      limit: ceiling,
      used: characters,
      message: `材料 ${characters} 字符超过字符上限 ${ceiling}（未配置模型上下文上限时的兜底）；请减少材料，本模块不会自动截断`,
    };
  }
  return {
    ok: true,
    characters,
    estimatedInputTokens: estimated,
    limitKind: 'characters',
    limit: ceiling,
    used: characters,
    message: null,
  };
}
