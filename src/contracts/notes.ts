import type { MaterialCoverage } from './material.js';
import type { ProviderResult } from './results.js';

/**
 * AI 简记卡。
 *
 * 约束：
 * - 作者论述（authorClaims）与 AI 解读（aiInterpretation）分开保存；
 * - 只有摘要时 abstractOnly 为 true，缺少证据的字段写入 unknownFields，不补写猜测；
 * - evidenceRefs 必须来自输入材料，模型自报的置信度不作为事实依据。
 */
export interface AiNote {
  oneLine: string | null;
  problem: string | null;
  method: string | null;
  keyFindings: string[];
  limitations: string[];
  readingValue: string | null;
  /** 材料无法支撑、返回“未知”的字段名。 */
  unknownFields: string[];
  /** 指向输入材料片段的 evidenceId。 */
  evidenceRefs: string[];
  abstractOnly: boolean;
  authorClaims: string[];
  aiInterpretation: string[];
  model: string;
  promptVersion: string;
  materialHash: string;
  generatedAt: string;
  coverage: MaterialCoverage;
  schemaVersion: string;
}

export type AiNoteResult = ProviderResult<AiNote>;

/** 用户编辑版与 AI 生成版分开保存，提交时都走 storage。 */
export interface NoteVariant {
  variant: 'ai_generated' | 'user_edited';
  note: AiNote;
  editedAt: string | null;
}

export interface NoteValidationIssue {
  field: string;
  reason: string;
}

/**
 * 校验简记的证据引用与材料覆盖是否自洽。
 * 只接受来自输入的 evidenceId；abstractOnly 时不得声称有全文证据。
 */
export function validateNote(
  note: AiNote,
  allowedEvidenceIds: readonly string[],
  abstractOnlyEvidenceIds: readonly string[] = [],
): NoteValidationIssue[] {
  const issues: NoteValidationIssue[] = [];
  const allowed = new Set(allowedEvidenceIds);
  for (const ref of note.evidenceRefs) {
    if (!allowed.has(ref)) issues.push({ field: 'evidenceRefs', reason: `证据 ${ref} 不在输入材料中` });
  }
  if (note.abstractOnly) {
    const abstractOnly = new Set(abstractOnlyEvidenceIds);
    for (const ref of note.evidenceRefs) {
      if (!abstractOnly.has(ref)) {
        issues.push({ field: 'evidenceRefs', reason: `仅摘要材料不得引用全文证据 ${ref}` });
      }
    }
  }
  if (note.abstractOnly && note.limitations.length === 0 && note.unknownFields.length === 0) {
    issues.push({ field: 'unknownFields', reason: '仅摘要材料必须显式标出无法判断的字段' });
  }
  return issues;
}
