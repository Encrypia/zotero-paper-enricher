import type { ItemRef } from '../../contracts/identity.js';
import type { AiNote, NoteVariant } from '../../contracts/notes.js';
import type { NoteContentPatch, NoteStateRegistry, NoteVariantEntry } from './types.js';

export function itemStateKey(item: ItemRef): string {
  return `${item.libraryId}:${item.itemKey}`;
}

/** 存储边界统一用契约的 NoteVariant 包装，写入与读取都走同一形状。 */
export function toNoteVariant(
  note: AiNote,
  variant: NoteVariant['variant'],
  editedAt: string | null,
): NoteVariant {
  return { variant, note, editedAt };
}

export function emptyVariantEntry(now: string): NoteVariantEntry {
  return {
    ai: null,
    user: null,
    locked: false,
    userEditedAt: null,
    aiMaterialHash: null,
    updatedAt: now,
  };
}

/** 会话内存实现；12 可通过 snapshot/restore 持久化到 prefs。 */
export function createMemoryNoteRegistry(): NoteStateRegistry {
  const entries = new Map<string, NoteVariantEntry>();
  return {
    read(item) {
      const entry = entries.get(itemStateKey(item));
      return entry ? cloneEntry(entry) : null;
    },
    write(item, entry) {
      entries.set(itemStateKey(item), cloneEntry(entry));
    },
    clear(item) {
      if (!item) {
        entries.clear();
        return;
      }
      entries.delete(itemStateKey(item));
    },
    snapshot() {
      const result: Record<string, NoteVariantEntry> = {};
      for (const [key, entry] of entries) result[key] = cloneEntry(entry);
      return result;
    },
    restore(snapshot) {
      entries.clear();
      for (const [key, entry] of Object.entries(snapshot)) entries.set(key, cloneEntry(entry));
    },
  };
}

function cloneEntry(entry: NoteVariantEntry): NoteVariantEntry {
  return {
    ai: entry.ai ? { ...entry.ai } : null,
    user: entry.user ? { ...entry.user } : null,
    locked: entry.locked,
    userEditedAt: entry.userEditedAt,
    aiMaterialHash: entry.aiMaterialHash,
    updatedAt: entry.updatedAt,
  };
}

export function sameNote(left: AiNote, right: AiNote): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * 用户编辑版的标记。
 *
 * 契约 StorageService.writeNote 只按 model|promptVersion|materialHash 去重，
 * 没有变体字段；本模块用 promptVersion 后缀区分用户版，既避免用户版覆盖 AI 版，
 * 也让重新打开会话后仍能识别哪一份是用户版（接口变更请求见 HANDOFF）。
 */
export const USER_EDIT_PROMPT_SUFFIX = '+user-edit';

export function isUserEditedNote(note: AiNote): boolean {
  return note.promptVersion.endsWith(USER_EDIT_PROMPT_SUFFIX);
}

/** 用户版：沿用 AI 版的模型、材料哈希与生成时间，只改内容并打上用户编辑标记。 */
export function toUserVariant(base: AiNote, patch: NoteContentPatch): AiNote {
  const patched = applyContentPatch(base, patch);
  return {
    ...patched,
    promptVersion: isUserEditedNote(base) ? base.promptVersion : `${base.promptVersion}${USER_EDIT_PROMPT_SUFFIX}`,
  };
}

/** 用户版始终优先展示；没有用户版时才用 AI 版。 */
export function preferredVariant(entry: NoteVariantEntry): NoteVariant | null {
  if (entry.user) return { variant: 'user_edited', note: entry.user, editedAt: entry.userEditedAt };
  if (entry.ai) return { variant: 'ai_generated', note: entry.ai, editedAt: null };
  return null;
}

/**
 * 用户编辑只覆盖内容字段：模型、提示词版本、材料哈希、生成时间等溯源字段沿用 AI 版，
 * 避免用户改一句话就把“哪个模型、哪份材料”改掉。
 */
export function applyContentPatch(base: AiNote, patch: NoteContentPatch): AiNote {
  const next: AiNote = { ...base };
  if (patch.oneLine !== undefined) next.oneLine = patch.oneLine;
  if (patch.problem !== undefined) next.problem = patch.problem;
  if (patch.method !== undefined) next.method = patch.method;
  if (patch.keyFindings !== undefined) next.keyFindings = [...patch.keyFindings];
  if (patch.limitations !== undefined) next.limitations = [...patch.limitations];
  if (patch.readingValue !== undefined) next.readingValue = patch.readingValue;
  if (patch.unknownFields !== undefined) next.unknownFields = [...patch.unknownFields];
  if (patch.evidenceRefs !== undefined) next.evidenceRefs = [...patch.evidenceRefs];
  if (patch.authorClaims !== undefined) next.authorClaims = [...patch.authorClaims];
  if (patch.aiInterpretation !== undefined) next.aiInterpretation = [...patch.aiInterpretation];
  return next;
}
