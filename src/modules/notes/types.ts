import type { AiMaterialInput } from '../../contracts/ai.js';
import type { ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { MaterialCoverage, PaperMaterial } from '../../contracts/material.js';
import type { AiNote, NoteVariant } from '../../contracts/notes.js';
import type { ProviderResult } from '../../contracts/results.js';
import type { AiService } from '../../contracts/services.js';
import type { StorageService, WriteOutcome } from '../../contracts/storage.js';

export const NOTES_MODULE_ID = 'notes';

/** 简记记录自身的版本号，与契约版本分开记录。 */
export const NOTE_SCHEMA_VERSION = '1.0.0';

/** 摘要材料的证据 id；全文材料的证据 id 直接使用 04 提供的 fragmentId。 */
export const ABSTRACT_EVIDENCE_ID = 'abstract';

/**
 * 作者关键词材料的证据 id（v1.1.2：优先使用 PaperMaterial.authorKeywords，
 * 不再由调用方额外注入）。关键词来自条目本身，因此可作为证据引用。
 */
export const AUTHOR_KEYWORDS_EVIDENCE_ID = 'author_keywords';

/** 本模块的提示词版本；材料或结构变化时必须同步递增。 */
export const NOTE_PROMPT_VERSION = '2026-10-23.1';

export const NOTE_SCHEMA_NAME = 'ai_note_v1';

export const DEFAULT_NOTE_MAX_OUTPUT_TOKENS = 1200;

/** 估算 prompt 固定开销（系统说明 + 围栏标记），仅用于预算判断。 */
export const NOTE_PROMPT_OVERHEAD_TOKENS = 320;

/** 只有摘要时无法判断、必须写入 unknownFields 的字段。 */
export const FULLTEXT_ONLY_FIELDS: readonly string[] = ['method', 'keyFindings', 'limitations'];

/** 作者论述必须能在材料中定位的最低字符重合比例。 */
export const CLAIM_GROUNDING_THRESHOLD = 0.5;

/** extra 中与 Ethereal Style 共享的字段名。 */
export const REMARK_FIELD = 'remark';

export const REMARK_MAX_LENGTH = 120;

export interface NoteBuildRequest {
  material: PaperMaterial;
  /**
   * 用户显式勾选“使用全文”。默认 false：只用摘要。
   * 勾选后界面必须提示“消耗大量 token、可能超出上下文”。
   */
  useFulltext?: boolean;
  /** previewNote() 返回的 previewId；generateNote 必须持有，否则拒绝生成。 */
  previewId?: string | null;
  /** 已有简记且材料未变时跳过（默认 true）。用户手动勾选重生成时传 force。 */
  skipIfUnchanged?: boolean;
  /** 强制重生成：跳过“材料未变”的复用判断。 */
  force?: boolean;
}

export interface NoteGenerationPreview {
  previewId: string;
  materialHash: string;
  coverage: MaterialCoverage;
  abstractOnly: boolean;
  useFulltext: boolean;
  materials: AiMaterialInput[];
  evidenceIds: string[];
  /** v1.1.2：本次使用的作者关键词（来自 PaperMaterial.authorKeywords）。 */
  authorKeywords: string[];
  totalCharacters: number;
  estimatedInputTokens: number;
  /** 始终为 false：本模块不自动截断材料。 */
  truncated: boolean;
  warnings: string[];
  note: string;
  existing: NoteStateSummary | null;
}

export type NotePreviewResult = ProviderResult<NoteGenerationPreview>;

/** 供界面决定显示哪一版、是否需要重生成。 */
export interface NoteStateSummary {
  item: ItemRef;
  materialHash: string | null;
  ai: AiNote | null;
  user: NoteVariant | null;
  locked: boolean;
  /** AI 版材料哈希与当前材料不一致：旧结果保留，但标记为过期。 */
  stale: boolean;
  /** AI 版是否过期（与 stale 同义，便于界面分开标注两版）。 */
  aiStale: boolean;
  /** 用户版是否基于旧材料；用户版不会被自动重写。 */
  userStale: boolean;
  staleReason: string | null;
  /** 界面以用户版为准；没有用户版时用 AI 版。 */
  preferred: NoteVariant | null;
}

export type NoteStateResult = ProviderResult<NoteStateSummary>;

/** 用户编辑只改内容字段；模型、版本、材料哈希等溯源字段沿用 AI 版。 */
export interface NoteContentPatch {
  oneLine?: string | null;
  problem?: string | null;
  method?: string | null;
  keyFindings?: string[];
  limitations?: string[];
  readingValue?: string | null;
  unknownFields?: string[];
  evidenceRefs?: string[];
  authorClaims?: string[];
  aiInterpretation?: string[];
}

export interface NoteVariantEntry {
  ai: AiNote | null;
  user: AiNote | null;
  /** 用户锁定后：AI 版继续更新，用户版不动，界面以用户版为准。 */
  locked: boolean;
  userEditedAt: string | null;
  /** AI 版最近一次使用的材料哈希，用于 stale 判断。 */
  aiMaterialHash: string | null;
  updatedAt: string;
}

/**
 * 变体与锁定状态。
 *
 * 契约 StorageService 只有 writeNote/readNotes，无法标注 ai_generated / user_edited，
 * 因此本模块自行保存变体归属；12 可注入持久化实现（接口变更请求见 HANDOFF）。
 */
export interface NoteStateRegistry {
  read(item: ItemRef): NoteVariantEntry | null;
  write(item: ItemRef, entry: NoteVariantEntry): void;
  clear(item?: ItemRef): void;
  snapshot(): Record<string, NoteVariantEntry>;
  restore(snapshot: Record<string, NoteVariantEntry>): void;
}

/** extra 字段读写；12 绑定到 StorageService 的 extra 写入能力（见 HANDOFF）。 */
export interface ExtraFieldWriteRequest {
  item: ItemRef;
  /** 读取时的当前值；写入前重新比对，避免覆盖并发修改。 */
  expectedCurrentValue: string | null;
  value: string;
}

export interface ExtraFieldStore {
  readExtra(item: ItemRef, ctx: JobContext): Promise<ProviderResult<string | null>>;
  writeExtra(request: ExtraFieldWriteRequest, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
}

export interface RemarkWriteRequest {
  item: ItemRef;
  /** 一句话概括；通常取自简记的 oneLine。 */
  oneLine: string;
  /** 已有 remark 时必须由用户手动确认后才允许覆盖。 */
  confirmOverwrite?: boolean;
}

export type RemarkWriteStatus = 'written' | 'skipped' | 'denied' | 'failed' | 'conflict';

export interface RemarkWriteOutcome {
  status: RemarkWriteStatus;
  /** 写入或已存在的一句话概括。 */
  remark: string | null;
  /** 写入前的 remark 值；没有该行时为 null。 */
  previous: string | null;
  reason: string | null;
  undoToken: string | null;
}

export type RemarkWriteResult = ProviderResult<RemarkWriteOutcome>;

export interface NotesServiceOptions {
  /** 唯一发起 AI 请求的入口。 */
  ai: AiService;
  /** 唯一允许写 Zotero 的服务。 */
  storage: StorageService;
  /** extra 读写通道；未提供时 remark 写入降级为 denied，不直接访问 Zotero。 */
  extra?: ExtraFieldStore | null;
  registry?: NoteStateRegistry;
  /** 模型上下文上限；配置后超限直接拒绝，不截断材料。 */
  contextLimitTokens?: number | null;
  /** 单次请求的字符上限；null 表示只受上下文上限约束。 */
  maxInputCharacters?: number | null;
  maxOutputTokens?: number | null;
}
