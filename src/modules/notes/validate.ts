import type { MaterialCoverage } from '../../contracts/material.js';
import type { AiNote, NoteValidationIssue } from '../../contracts/notes.js';
import {
  CLAIM_GROUNDING_THRESHOLD,
  NOTE_SCHEMA_VERSION,
} from './types.js';

/**
 * 归一化：全角转半角（NFKC）、去千分位、去百分号周围空格、统一空白与大小写。
 * 数值比对与作者论述定位都基于同一套归一化，避免“45.2％”与“45.2%”被当成两个值。
 */
export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1')
    .replace(/\s*([%‰×倍])\s*/g, '$1')
    .replace(/[\s\u3000]+/g, ' ')
    .trim()
    .toLowerCase();
}

const NUMERIC_TOKEN = /[0-9]+(?:[.,][0-9]+)*(?:[%‰×倍])?/g;
const UNIT_SUFFIX = /[%‰×倍]$/;

/** 抽出文本中的数值结论（含百分比、倍数）；已归一化。 */
export function numericTokens(text: string): string[] {
  const normalized = normalizeForMatch(text);
  const matches = normalized.match(NUMERIC_TOKEN) ?? [];
  const tokens: string[] = [];
  for (const match of matches) {
    const token = match.trim();
    if (token && !tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}

export interface TextClaim {
  field: string;
  text: string;
}

/** 所有可能包含数值结论的文本字段。 */
export function collectTextClaims(note: AiNote): TextClaim[] {
  const claims: TextClaim[] = [];
  const push = (field: string, text: string | null): void => {
    if (text && text.trim()) claims.push({ field, text });
  };
  push('oneLine', note.oneLine);
  push('problem', note.problem);
  push('method', note.method);
  push('readingValue', note.readingValue);
  for (const finding of note.keyFindings) push('keyFindings', finding);
  for (const limitation of note.limitations) push('limitations', limitation);
  for (const claim of note.authorClaims) push('authorClaims', claim);
  for (const interpretation of note.aiInterpretation) push('aiInterpretation', interpretation);
  return claims;
}

/**
 * 数值结论必须在材料原文里有对应文本。
 * 只做归一化后的字面比对：不做换算、不按数量级放宽，找不到即视为编造。
 */
export function findUnsupportedNumbers(note: AiNote, corpus: string): NoteValidationIssue[] {
  const normalizedCorpus = normalizeForMatch(corpus);
  const issues: NoteValidationIssue[] = [];
  for (const claim of collectTextClaims(note)) {
    for (const token of numericTokens(claim.text)) {
      const bare = token.replace(UNIT_SUFFIX, '');
      const supported = normalizedCorpus.includes(token) || (bare.length > 0 && normalizedCorpus.includes(bare));
      if (!supported) {
        issues.push({ field: claim.field, reason: `数值“${token}”在材料中找不到对应文本` });
      }
    }
  }
  return issues;
}

function significantTokens(text: string): string[] {
  const normalized = normalizeForMatch(text);
  const tokens: string[] = [];
  for (const word of normalized.match(/[a-z0-9]+/g) ?? []) tokens.push(word);
  for (const run of normalized.match(/[\u3400-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      tokens.push(run);
      continue;
    }
    for (let index = 0; index < run.length - 1; index += 1) tokens.push(run.slice(index, index + 2));
  }
  return tokens;
}

/** 文本在材料中的字符重合比例；用于判断“原文明确表述”与“补写的实验细节”。 */
export function groundingRatio(text: string, corpus: string): number {
  const tokens = significantTokens(text);
  if (tokens.length === 0) return 1;
  const normalizedCorpus = normalizeForMatch(corpus);
  let hits = 0;
  for (const token of tokens) {
    if (normalizedCorpus.includes(token)) hits += 1;
  }
  return hits / tokens.length;
}

export interface RawNoteDraft {
  oneLine: string | null;
  problem: string | null;
  method: string | null;
  keyFindings: string[];
  limitations: string[];
  readingValue: string | null;
  unknownFields: string[];
  evidenceRefs: string[];
  authorClaims: string[];
  aiInterpretation: string[];
}

const PLACEHOLDER = /^(未知|不详|未提及|未提供|暂无|无|n\/a|na|null|unknown|none|not reported|not available|not mentioned)$/i;

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\s\u3000]+/g, ' ').trim();
  if (!trimmed || PLACEHOLDER.test(trimmed)) return null;
  return trimmed;
}

function cleanList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    const text = cleanText(item);
    if (text === null) continue;
    if (!result.includes(text)) result.push(text);
    if (result.length >= limit) break;
  }
  return result;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * 读取模型输出。占位文本（“未知”“N/A”）视为缺失，避免把占位符当结论写进卡片。
 * 篇幅按任务要求收紧：关键发现最多 4 条、局限最多 3 条。
 */
export function readRawNote(value: unknown): RawNoteDraft {
  const raw = asRecord(value);
  return {
    oneLine: cleanText(raw.oneLine),
    problem: cleanText(raw.problem),
    method: cleanText(raw.method),
    keyFindings: cleanList(raw.keyFindings, 4),
    limitations: cleanList(raw.limitations, 3),
    readingValue: cleanText(raw.readingValue),
    unknownFields: cleanList(raw.unknownFields, 16),
    evidenceRefs: cleanList(raw.evidenceRefs, 64),
    authorClaims: cleanList(raw.authorClaims, 6),
    aiInterpretation: cleanList(raw.aiInterpretation, 6),
  };
}

export interface NoteMeta {
  model: string;
  promptVersion: string;
  materialHash: string;
  generatedAt: string;
  coverage: MaterialCoverage;
  abstractOnly: boolean;
  schemaVersion?: string;
}

/** 模型输出 + 溯源信息 → 简记卡。 */
export function buildNoteFromDraft(draft: RawNoteDraft, meta: NoteMeta): AiNote {
  return {
    oneLine: draft.oneLine,
    problem: draft.problem,
    method: draft.method,
    keyFindings: [...draft.keyFindings],
    limitations: [...draft.limitations],
    readingValue: draft.readingValue,
    unknownFields: [...draft.unknownFields],
    evidenceRefs: [...draft.evidenceRefs],
    abstractOnly: meta.abstractOnly,
    authorClaims: [...draft.authorClaims],
    aiInterpretation: [...draft.aiInterpretation],
    model: meta.model,
    promptVersion: meta.promptVersion,
    materialHash: meta.materialHash,
    generatedAt: meta.generatedAt,
    coverage: meta.coverage,
    schemaVersion: meta.schemaVersion ?? NOTE_SCHEMA_VERSION,
  };
}

function addUnknownField(fields: string[], field: string): void {
  if (!fields.includes(field)) fields.push(field);
}

/**
 * 仅摘要时：依赖全文的字段一旦为空，就必须显式写入 unknownFields，
 * 不允许留空后由界面或调用方自由补全。
 */
export function ensureAbstractOnlyUnknowns(note: AiNote): AiNote {
  if (!note.abstractOnly) return note;
  const unknownFields = [...note.unknownFields];
  if (note.method === null) addUnknownField(unknownFields, 'method');
  if (note.keyFindings.length === 0) addUnknownField(unknownFields, 'keyFindings');
  if (note.limitations.length === 0) addUnknownField(unknownFields, 'limitations');
  return { ...note, unknownFields };
}

/**
 * 仅摘要时：依赖全文的字段若在摘要里找不到对应表述，按“降级”处理——
 * 清空该字段并写入 unknownFields，而不是把猜测的实验细节留在卡片里。
 */
export function downgradeUngroundedFulltextFields(
  note: AiNote,
  corpus: string,
): { note: AiNote; clearedFields: string[]; droppedItems: number } {
  if (!note.abstractOnly) return { note, clearedFields: [], droppedItems: 0 };
  const clearedFields: string[] = [];
  const unknownFields = [...note.unknownFields];
  let droppedItems = 0;

  const grounded = (text: string): boolean => groundingRatio(text, corpus) >= CLAIM_GROUNDING_THRESHOLD;
  const keepGrounded = (items: readonly string[]): string[] => {
    const kept = items.filter(grounded);
    droppedItems += items.length - kept.length;
    return kept;
  };

  let method = note.method;
  if (method !== null && !grounded(method)) {
    method = null;
    clearedFields.push('method');
    addUnknownField(unknownFields, 'method');
  }

  const keyFindings = keepGrounded(note.keyFindings);
  if (keyFindings.length === 0 && note.keyFindings.length > 0) {
    clearedFields.push('keyFindings');
  }
  if (keyFindings.length === 0) addUnknownField(unknownFields, 'keyFindings');

  const limitations = keepGrounded(note.limitations);
  if (limitations.length === 0 && note.limitations.length > 0) {
    clearedFields.push('limitations');
  }
  if (limitations.length === 0) addUnknownField(unknownFields, 'limitations');

  return { note: { ...note, method, keyFindings, limitations, unknownFields }, clearedFields, droppedItems };
}

/**
 * authorClaims 只放原文明确表述。找不到对应文本的条目被移除，
 * 不会被改写进 aiInterpretation（推断与论述不混写）。
 */
export function dropUngroundedClaims(note: AiNote, corpus: string): { note: AiNote; droppedClaims: number } {
  if (note.authorClaims.length === 0) return { note, droppedClaims: 0 };
  const kept = note.authorClaims.filter((claim) => groundingRatio(claim, corpus) >= CLAIM_GROUNDING_THRESHOLD);
  return { note: { ...note, authorClaims: kept }, droppedClaims: note.authorClaims.length - kept.length };
}

/** 关键发现必须引用证据；没有证据的“关键发现”视为编造。 */
export function findMissingEvidenceIssue(note: AiNote): NoteValidationIssue[] {
  if (note.keyFindings.length > 0 && note.evidenceRefs.length === 0) {
    return [{ field: 'evidenceRefs', reason: '关键发现缺少证据引用' }];
  }
  return [];
}

export function describeIssues(issues: readonly NoteValidationIssue[]): string {
  return issues.map((issue) => `${issue.field}：${issue.reason}`).join('；');
}
