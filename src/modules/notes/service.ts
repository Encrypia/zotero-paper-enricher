import type { AiStructuredRequest, AiStructuredResult } from '../../contracts/ai.js';
import type { ErrorCode, ProviderError } from '../../contracts/errors.js';
import { redactSecrets } from '../../contracts/errors.js';
import type { ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { PaperMaterial } from '../../contracts/material.js';
import type { AiNote, AiNoteResult, NoteVariant } from '../../contracts/notes.js';
import { validateNote } from '../../contracts/notes.js';
import { createProvenance } from '../../contracts/provenance.js';
import {
  cancelled,
  failed,
  notFound,
  partial,
  succeeded,
  type ProviderAttempt,
  type ProviderResult,
} from '../../contracts/results.js';
import type { NoteBuildOptions, NotesService } from '../../contracts/services.js';
import type { WriteOutcome, WriteStatus } from '../../contracts/storage.js';
import { normalizeNoteVariants } from '../../contracts/storage.js';
import { isAborted } from '../../core/cancellation.js';
import { fulltextBudget, packNoteMaterials, summarizeHierarchically } from './hierarchical.js';
import {
  evaluateNoteBudget,
  resolveNoteMaterial,
  type ResolvedNoteMaterial,
} from './material.js';
import { NOTE_SCHEMA, NOTE_SYSTEM_PROMPT, noteCacheKey } from './prompt.js';
import { buildRemark, mergeRemark } from './remark.js';
import {
  DEFAULT_NOTE_MAX_OUTPUT_TOKENS,
  NOTE_PROMPT_VERSION,
  NOTE_SCHEMA_NAME,
  type NoteBuildRequest,
  type NoteContentPatch,
  type NoteGenerationPreview,
  type NotePreviewResult,
  type NoteStateResult,
  type NoteStateSummary,
  type NoteVariantEntry,
  type NotesServiceOptions,
  type RemarkWriteOutcome,
  type RemarkWriteRequest,
  type RemarkWriteResult,
  type RemarkWriteStatus,
} from './types.js';
import {
  createMemoryNoteRegistry,
  emptyVariantEntry,
  isUserEditedNote,
  preferredVariant,
  sameNote,
  toNoteVariant,
  toUserVariant,
} from './variants.js';
import {
  buildNoteFromDraft,
  describeIssues,
  downgradeUngroundedFulltextFields,
  dropUngroundedClaims,
  ensureAbstractOnlyUnknowns,
  findMissingEvidenceIssue,
  findUnsupportedNumbers,
  readRawNote,
} from './validate.js';

const PREVIEW_CAPACITY = 32;

/** 本模块对外的额外能力；契约 NotesService 只声明 buildNote。 */
export interface NotesServiceMethods extends NotesService {
  previewNote(request: NoteBuildRequest, ctx: JobContext): Promise<NotePreviewResult>;
  generateNote(request: NoteBuildRequest, ctx: JobContext): Promise<AiNoteResult>;
  readNoteState(item: ItemRef, material: PaperMaterial | null, ctx: JobContext): Promise<NoteStateResult>;
  saveUserEdit(item: ItemRef, patch: NoteContentPatch, ctx: JobContext): Promise<ProviderResult<WriteOutcome>>;
  setLock(item: ItemRef, locked: boolean, ctx: JobContext): ProviderResult<NoteStateSummary>;
  writeRemark(request: RemarkWriteRequest, ctx: JobContext): Promise<RemarkWriteResult>;
  /** 供 12 持久化变体归属（锁定状态与 editedAt）。 */
  readonly registry: NonNullable<NotesServiceOptions['registry']>;
}

function noteError(code: ErrorCode, message: string): ProviderError {
  return {
    code,
    message: redactSecrets(message).slice(0, 300),
    retryable: false,
    skipProviderForJob: false,
    httpStatus: null,
    provider: 'notes',
  };
}

function localProvenance(ctx: JobContext, note: string | null = null) {
  return createProvenance({ provider: 'notes', sourceUrl: null, fetchedAt: ctx.now(), method: 'local', note });
}

function notRequestedWithNote<T>(message: string, attempts: ProviderAttempt[]): ProviderResult<T> {
  return { status: 'not_requested', value: null, provenance: null, error: null, attempts, note: message };
}

function succeededWithNote<T>(
  value: T,
  provenance: ReturnType<typeof localProvenance>,
  note: string,
  attempts: ProviderAttempt[] = [],
): ProviderResult<T> {
  return { status: 'success', value, provenance, error: null, attempts, note };
}

interface PreviewEntry {
  hierarchical: boolean;
  request: AiStructuredRequest;
  aiPreviewId: string;
  resolved: ResolvedNoteMaterial;
  fingerprint: string;
  createdAt: string;
}

function materialFingerprint(resolved: ResolvedNoteMaterial, useFulltext: boolean): string {
  return JSON.stringify({
    materialHash: resolved.materialHash,
    useFulltext,
    materials: resolved.materials.map((item) => [item.materialId, item.kind, item.text]),
  });
}

export function createNotesService(options: NotesServiceOptions): NotesServiceMethods {
  const registry = options.registry ?? createMemoryNoteRegistry();
  const maxOutputTokens = options.maxOutputTokens ?? DEFAULT_NOTE_MAX_OUTPUT_TOKENS;
  const explicitContextLimit = options.contextLimitTokens ?? null;
  const maxInputCharacters = options.maxInputCharacters ?? null;
  /** 显式配置优先；未配置时用 AiService.readConfig?.() 的只读配置（v1.1.2）。 */
  const readContextLimit = (): number | null => {
    if (explicitContextLimit !== null) return explicitContextLimit;
    const config = options.ai.readConfig?.() ?? null;
    return config?.contextLimitTokens ?? null;
  };
  const budgetFor = (resolved: ResolvedNoteMaterial) => {
    const input = { contextLimitTokens: readContextLimit(), maxInputCharacters, maxOutputTokens };
    return resolved.usedFulltext ? fulltextBudget(input) : input;
  };
  const previews = new Map<string, PreviewEntry>();
  let previewCounter = 0;

  const rememberPreview = (previewId: string, entry: PreviewEntry): void => {
    previews.set(previewId, entry);
    while (previews.size > PREVIEW_CAPACITY) {
      const oldest = previews.keys().next();
      if (oldest.done) break;
      previews.delete(oldest.value);
    }
  };

  const buildStructuredRequest = (resolved: ResolvedNoteMaterial): AiStructuredRequest => ({
    task: 'notes',
    systemPrompt: NOTE_SYSTEM_PROMPT,
    materials: resolved.materials.map((item) => ({ ...item })),
    schemaName: NOTE_SCHEMA_NAME,
    schema: NOTE_SCHEMA,
    maxOutputTokens,
    cacheKey: noteCacheKey(resolved.materialHash, resolved.usedFulltext, NOTE_PROMPT_VERSION),
    maxInputCharacters,
    confirmation: null,
  });

  const summarizeState = (
    item: ItemRef,
    entry: NoteVariantEntry,
    material: PaperMaterial | null,
  ): NoteStateSummary => {
    const currentHash = material?.materialHash?.trim() ? material.materialHash.trim() : null;
    const aiStale = currentHash !== null && entry.ai !== null && entry.ai.materialHash !== currentHash;
    const userStale = currentHash !== null && entry.user !== null && entry.user.materialHash !== currentHash;
    return {
      item,
      materialHash: currentHash,
      ai: entry.ai,
      user: entry.user ? { variant: 'user_edited', note: entry.user, editedAt: entry.userEditedAt } : null,
      locked: entry.locked,
      stale: aiStale,
      aiStale,
      userStale,
      staleReason: aiStale
        ? `材料哈希已变化（当前 ${currentHash}）；旧简记已标记为过期，未删除`
        : null,
      preferred: preferredVariant(entry),
    };
  };

  const previewNote = async (request: NoteBuildRequest, ctx: JobContext): Promise<NotePreviewResult> => {
    const logger = ctx.logger.child('notes');
    if (isAborted(ctx.signal)) return cancelled<NoteGenerationPreview>();
    const useFulltext = request.useFulltext === true;
    const resolved = resolveNoteMaterial(request.material, useFulltext);
    if (!resolved) {
      return notFound<NoteGenerationPreview>([], '没有可用的摘要或全文材料，无法生成简记');
    }

    const budget = evaluateNoteBudget({
      materials: resolved.materials,
      ...budgetFor(resolved),
    });
    if (!budget.ok && !resolved.usedFulltext) {
      logger.warn('简记材料超出预算，已拒绝', {
        characters: budget.totalCharacters,
        estimatedInputTokens: budget.estimatedInputTokens,
      });
      return failed<NoteGenerationPreview>(noteError('unsupported', budget.message ?? '超出输入预算'));
    }

    const structured = buildStructuredRequest(resolved);
    const hierarchical = !budget.ok && resolved.usedFulltext;
    let segmentCount = 1;
    if (hierarchical) {
      try {
        const groups = packNoteMaterials(resolved.materials, budgetFor(resolved));
        segmentCount = groups.length;
        structured.materials = groups[0] ?? [];
      } catch { return failed<NoteGenerationPreview>(noteError('unsupported', '上下文不足以容纳文本与输出预留，无法开始分段总结')); }
    }
    let aiPreviewId: string;
    try {
      const preview = await options.ai.previewMaterials(structured, ctx);
      aiPreviewId = preview.previewId;
    } catch (error) {
      return failed<NoteGenerationPreview>(
        noteError('unknown', `材料预览失败：${error instanceof Error ? error.message : String(error)}`),
      );
    }

    const item = request.material.identity.item;
    const existingEntry = item ? registry.read(item) : null;
    const warnings = [...resolved.warnings];
    if (useFulltext) {
      warnings.push(`已选择完整全文：${hierarchical ? `将分 ${segmentCount} 段总结并合并整篇结果` : '单次请求可容纳'}，会消耗额外 token，不丢弃超限段落。`);
    }
    if (!request.material.hasFulltext) {
      warnings.push('该条目没有可用全文，简记只能基于摘要。');
    }

    previewCounter += 1;
    const previewId = `note-preview-${previewCounter}-${resolved.materialHash.slice(0, 8)}`;
    rememberPreview(previewId, {
      hierarchical,
      request: structured,
      aiPreviewId,
      resolved,
      fingerprint: materialFingerprint(resolved, useFulltext),
      createdAt: ctx.now(),
    });

    const value: NoteGenerationPreview = {
      previewId,
      materialHash: resolved.materialHash,
      coverage: resolved.coverage,
      abstractOnly: resolved.abstractOnly,
      useFulltext: resolved.usedFulltext,
      materials: resolved.materials.map((material) => ({ ...material })),
      evidenceIds: [...resolved.evidenceIds],
      authorKeywords: [...resolved.authorKeywords],
      totalCharacters: resolved.totalCharacters,
      estimatedInputTokens: resolved.estimatedInputTokens,
      truncated: false,
      warnings,
      note: [
        `共 ${resolved.materials.length} 段材料、${resolved.totalCharacters} 字符；估算 ${resolved.estimatedInputTokens} token。`,
        resolved.abstractOnly ? '本次只使用摘要：依赖全文的字段会标记为未知。' : '本次使用全文材料。',
        '确认后才会发送，一次确认只对应当前材料内容。',
      ].join(' '),
      existing: item && existingEntry ? summarizeState(item, existingEntry, request.material) : null,
    };
    return succeeded(value, localProvenance(ctx, 'preview'));
  };

  const generateNote = async (request: NoteBuildRequest, ctx: JobContext): Promise<AiNoteResult> => {
    const logger = ctx.logger.child('notes');
    if (isAborted(ctx.signal)) return cancelled<AiNote>();
    const useFulltext = request.useFulltext === true;
    const resolved = resolveNoteMaterial(request.material, useFulltext);
    if (!resolved) return notFound<AiNote>([], '没有可用的摘要或全文材料，无法生成简记');

    const budget = evaluateNoteBudget({
      materials: resolved.materials,
      ...budgetFor(resolved),
    });
    if (!budget.ok && !resolved.usedFulltext) {
      logger.warn('简记材料超出预算，已拒绝', { characters: budget.totalCharacters });
      return failed<AiNote>(noteError('unsupported', budget.message ?? '超出输入预算'));
    }

    const item = request.material.identity.item;
    const entry = item ? registry.read(item) : null;

    if (!request.force && request.skipIfUnchanged !== false && entry?.ai) {
      const unchanged =
        entry.aiMaterialHash === resolved.materialHash && entry.ai.coverage === resolved.coverage;
      if (unchanged) {
        logger.info('材料未变化，复用已有简记', { materialHash: resolved.materialHash });
        return succeededWithNote(
          entry.ai,
          localProvenance(ctx, 'reused'),
          '材料未变化，已复用已有简记；需要重生成请手动勾选。',
        );
      }
    }

    const previewId = request.previewId?.trim() ?? '';
    const preview = previewId ? previews.get(previewId) : undefined;
    if (!preview) {
      return failed<AiNote>(
        noteError('unsupported', '未确认简记预览，已拒绝生成；请先调用 previewNote 获取 previewId'),
      );
    }
    const fingerprint = materialFingerprint(resolved, useFulltext);
    if (preview.fingerprint !== fingerprint) {
      previews.delete(previewId);
      return failed<AiNote>(
        noteError('unsupported', '材料或选项已变化，预览确认失效；请重新预览后再生成'),
      );
    }

    const confirmedRequest: AiStructuredRequest = {
      ...preview.request,
      confirmation: { previewId: preview.aiPreviewId, confirmedAt: ctx.now() },
    };

    let result: AiStructuredResult<unknown>;
    try {
      result = preview.hierarchical || !budget.ok
        ? await summarizeHierarchically(resolved, { ai: options.ai, ...budgetFor(resolved) }, ctx)
        : await options.ai.generateStructured<unknown>(confirmedRequest, ctx);
    } catch (error) {
      return failed<AiNote>(
        noteError('unknown', `AI 请求异常：${error instanceof Error ? error.message : String(error)}`),
      );
    }

    if (result.status === 'cancelled') return cancelled<AiNote>(result.attempts);
    if (result.status === 'not_requested') {
      return notRequestedWithNote<AiNote>('AI 服务未启用，简记未生成。', result.attempts);
    }
    if (result.status === 'not_found') {
      return notFound<AiNote>(result.attempts, result.note ?? 'AI 服务未返回简记结果');
    }
    if (result.status === 'failed') {
      const error = result.error;
      if (error && error.code === 'unsupported' && /未配置/.test(error.message)) {
        logger.warn('AI 未配置，简记降级为未请求');
        return notRequestedWithNote<AiNote>(`AI 未配置，简记未生成：${error.message}`, result.attempts);
      }
      return failed<AiNote>(error ?? noteError('unknown', 'AI 请求失败'), result.attempts);
    }

    const response = result.value;
    if (!response) return failed<AiNote>(noteError('invalid_response', 'AI 返回为空'), result.attempts);

    const draft = readRawNote(response.value);
    let note = buildNoteFromDraft(draft, {
      model: response.model || 'unknown',
      promptVersion: NOTE_PROMPT_VERSION,
      materialHash: resolved.materialHash,
      generatedAt: response.generatedAt || ctx.now(),
      coverage: resolved.coverage,
      abstractOnly: resolved.abstractOnly,
    });

    const issues = [
      ...findUnsupportedNumbers(note, resolved.corpus),
      ...validateNote(note, resolved.evidenceIds, resolved.abstractOnlyEvidenceIds),
      ...findMissingEvidenceIssue(note),
    ];
    if (issues.length > 0) {
      logger.warn('简记校验失败，已整条拒绝', {
        issueCount: issues.length,
        fields: [...new Set(issues.map((issue) => issue.field))].join(','),
      });
      return failed<AiNote>(
        noteError('invalid_response', `简记校验失败，已整条拒绝：${describeIssues(issues)}`),
        result.attempts,
      );
    }

    const downgraded = downgradeUngroundedFulltextFields(note, resolved.corpus);
    note = ensureAbstractOnlyUnknowns(downgraded.note);
    const claims = dropUngroundedClaims(note, resolved.corpus);
    note = claims.note;

    const notes: string[] = [];
    if (downgraded.clearedFields.length > 0) {
      notes.push(`已清空无法在材料中定位的字段：${downgraded.clearedFields.join('、')}`);
    }
    if (downgraded.droppedItems > 0) notes.push(`已移除 ${downgraded.droppedItems} 条无法定位的细节`);
    if (claims.droppedClaims > 0) notes.push(`已移除 ${claims.droppedClaims} 条无法在材料中定位的作者论述`);
    if (resolved.warnings.length > 0) logger.info('简记材料说明', { warnings: resolved.warnings.join(' ') });

    let saved = false;
    let saveReason: string | null = null;
    const aiVariant = toNoteVariant(note, 'ai_generated', null);
    if (!item) {
      saveReason = '条目不在库中，简记未保存';
    } else {
      const written = await options.storage.writeNote(item, aiVariant.note, ctx);
      const outcome = written.value;
      saved =
        (written.status === 'success' || written.status === 'partial') && outcome?.status === 'written';
      if (!saved) {
        saveReason = `简记未保存：${outcome?.reason ?? written.note ?? written.error?.message ?? '写入未完成'}`;
      }
    }
    if (saveReason) notes.push(saveReason);

    if (item) {
      const base = entry ?? emptyVariantEntry(ctx.now());
      registry.write(item, {
        ...base,
        ai: note,
        aiMaterialHash: resolved.materialHash,
        updatedAt: ctx.now(),
      });
    }

    const provenance = result.provenance ?? localProvenance(ctx, notes.join(' ') || null);
    if (notes.length > 0) {
      return partial(note, provenance, notes.join(' '), result.attempts);
    }
    return succeeded(note, provenance, result.attempts);
  };

  /**
   * 契约方法（v1.1.2）：`options` 可显式选择全文、复用预览确认或强制重生成。
   * 未提供 options 时沿用默认策略：只用摘要，并且必须经过预览确认。
   */
  const buildNote = async (
    material: PaperMaterial,
    ctx: JobContext,
    buildOptions?: NoteBuildOptions,
  ): Promise<AiNoteResult> => {
    const useFulltext = buildOptions?.useFulltext === true;
    const force = buildOptions?.force === true;
    const providedPreviewId = buildOptions?.previewId?.trim();
    if (providedPreviewId) {
      return generateNote({ material, useFulltext, previewId: providedPreviewId, force }, ctx);
    }
    const preview = await previewNote({ material, useFulltext }, ctx);
    if ((preview.status !== 'success' && preview.status !== 'partial') || !preview.value) {
      return {
        status: preview.status,
        value: null,
        provenance: null,
        error: preview.error,
        attempts: preview.attempts,
        note: preview.note,
      };
    }
    return generateNote({ material, useFulltext, previewId: preview.value.previewId, force }, ctx);
  };

  const readNoteState = async (
    item: ItemRef,
    material: PaperMaterial | null,
    ctx: JobContext,
  ): Promise<NoteStateResult> => {
    const entry = registry.read(item) ?? emptyVariantEntry(ctx.now());
    const stored = await options.storage.readNotes(item, ctx);
    // v1.1.2：存储里可能是裸 AiNote（旧记录）或 NoteVariant，统一归一化后再分类。
    const storedVariants: NoteVariant[] =
      (stored.status === 'success' || stored.status === 'partial') && stored.value
        ? normalizeNoteVariants(stored.value.variants)
        : [];

    const isUserVariant = (variant: NoteVariant): boolean =>
      variant.variant === 'user_edited' || isUserEditedNote(variant.note);
    const userVariants = storedVariants.filter(isUserVariant);
    const aiVariants = storedVariants.filter((variant) => !isUserVariant(variant));
    const latestUser = userVariants.length > 0 ? userVariants[userVariants.length - 1] ?? null : null;
    const user = entry.user ?? latestUser?.note ?? null;
    const userEditedAt = entry.userEditedAt ?? latestUser?.editedAt ?? null;
    const matchedAi = entry.ai
      ? aiVariants.find((variant) => sameNote(variant.note, entry.ai as AiNote))
      : undefined;
    const latestAi = aiVariants.length > 0 ? aiVariants[aiVariants.length - 1]?.note ?? null : null;
    const ai = matchedAi?.note ?? latestAi ?? entry.ai;

    const next: NoteVariantEntry = {
      ai: ai ?? null,
      user: user ?? null,
      locked: entry.locked,
      userEditedAt,
      aiMaterialHash: ai?.materialHash ?? entry.aiMaterialHash,
      updatedAt: ctx.now(),
    };
    registry.write(item, next);
    return succeeded(
      summarizeState(item, next, material),
      stored.provenance ?? localProvenance(ctx, 'state'),
    );
  };

  const saveUserEdit = async (
    item: ItemRef,
    patch: NoteContentPatch,
    ctx: JobContext,
  ): Promise<ProviderResult<WriteOutcome>> => {
    const entry = registry.read(item);
    let base = entry?.ai ?? null;
    if (!base) {
      const stored = await options.storage.readNotes(item, ctx);
      const variants: NoteVariant[] =
        (stored.status === 'success' || stored.status === 'partial') && stored.value
          ? normalizeNoteVariants(stored.value.variants)
          : [];
      const latest = variants.length > 0 ? variants[variants.length - 1] : undefined;
      base = latest?.note ?? null;
    }
    if (!base) {
      return failed<WriteOutcome>(
        noteError('unsupported', '没有可编辑的 AI 简记：请先生成简记再修改'),
      );
    }
    if (patch.evidenceRefs) {
      const allowed = new Set(base.evidenceRefs);
      const invalid = patch.evidenceRefs.filter((ref) => !allowed.has(ref));
      if (invalid.length > 0) {
        return failed<WriteOutcome>(
          noteError('invalid_response', `用户版的证据必须来自原简记：${invalid.join('、')}`),
        );
      }
    }

    const userVariant = toNoteVariant(toUserVariant(base, patch), 'user_edited', ctx.now());
    const written = await options.storage.writeNote(item, userVariant.note, ctx);
    if (written.status === 'failed' || written.status === 'cancelled' || !written.value) {
      return written;
    }
    if (written.value.status === 'written') {
      const current = registry.read(item) ?? emptyVariantEntry(ctx.now());
      registry.write(item, {
        ...current,
        user: userVariant.note,
        userEditedAt: userVariant.editedAt,
        updatedAt: ctx.now(),
      });
    }
    return written;
  };

  const setLock = (item: ItemRef, locked: boolean, ctx: JobContext): ProviderResult<NoteStateSummary> => {
    const entry = registry.read(item) ?? emptyVariantEntry(ctx.now());
    const next: NoteVariantEntry = { ...entry, locked, updatedAt: ctx.now() };
    registry.write(item, next);
    return succeeded(summarizeState(item, next, null), localProvenance(ctx, 'lock'));
  };

  const writeRemark = async (
    request: RemarkWriteRequest,
    ctx: JobContext,
  ): Promise<RemarkWriteResult> => {
    const remark = buildRemark(request.oneLine);
    const provenance = localProvenance(ctx, 'remark');
    if (!remark) {
      return succeeded<RemarkWriteOutcome>(
        { status: 'skipped', remark: null, previous: null, reason: '没有可用的一句话概括，remark 未写入', undoToken: null },
        provenance,
      );
    }
    const store = options.extra ?? null;
    if (!store) {
      return succeeded<RemarkWriteOutcome>(
        {
          status: 'denied',
          remark,
          previous: null,
          reason: '未提供 extra 写入能力，remark 未写入（本模块不直接访问 Zotero）',
          undoToken: null,
        },
        provenance,
      );
    }

    const current = await store.readExtra(request.item, ctx);
    if (current.status !== 'success' && current.status !== 'partial') {
      return failed<RemarkWriteOutcome>(
        current.error ?? noteError('unknown', '读取 extra 失败，remark 未写入'),
        current.attempts,
      );
    }
    const currentExtra = current.value ?? null;
    const merged = mergeRemark(currentExtra, remark, request.confirmOverwrite === true);
    if (merged.action === 'occupied') {
      return succeeded<RemarkWriteOutcome>(
        {
          status: 'skipped',
          remark,
          previous: merged.existing,
          reason: '已有 remark，未覆盖；需要更新请手动确认后再写入',
          undoToken: null,
        },
        provenance,
      );
    }
    if (merged.action === 'unchanged') {
      return succeeded<RemarkWriteOutcome>(
        { status: 'skipped', remark, previous: merged.existing, reason: 'remark 已是该内容', undoToken: null },
        provenance,
      );
    }

    const written = await store.writeExtra(
      { item: request.item, expectedCurrentValue: currentExtra, value: merged.extra },
      ctx,
    );
    if (written.status === 'failed' || written.status === 'cancelled' || !written.value) {
      return failed<RemarkWriteOutcome>(
        written.error ?? noteError('unknown', '写入 extra 失败，remark 未写入'),
        written.attempts,
      );
    }
    const outcome = written.value;
    return succeeded<RemarkWriteOutcome>(
      {
        status: mapWriteStatus(outcome.status),
        remark,
        previous: merged.existing,
        reason: outcome.reason,
        undoToken: outcome.undoToken,
      },
      written.provenance ?? provenance,
      written.attempts,
    );
  };

  return {
    registry,
    previewNote,
    generateNote,
    buildNote,
    readNoteState,
    saveUserEdit,
    setLock,
    writeRemark,
  };
}

function mapWriteStatus(status: WriteStatus): RemarkWriteStatus {
  switch (status) {
    case 'written':
      return 'written';
    case 'conflict':
      return 'conflict';
    case 'denied':
      return 'denied';
    case 'skipped':
      return 'skipped';
    default:
      return 'failed';
  }
}
