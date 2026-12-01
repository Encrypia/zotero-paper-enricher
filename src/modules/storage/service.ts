/**
 * StorageService 与 IdentityService 的离线实现。
 *
 * 装配方式（12 集成时替换 reader/writer/backend 的真实实现即可）：
 *
 * ```ts
 * const { storage, identity } = createStorageServices({
 *   reader: zoteroGateway,
 *   writer: zoteroGateway,
 *   backend: createMemoryStorageBackend(),
 * });
 * ```
 *
 * 约定：
 * - 不联网、不直接访问 Zotero；所有条目读写都经过注入的接口；
 * - 业务失败用 `WriteOutcome.status` 表达（denied/conflict/skipped），
 *   只有真正异常才返回 `failed`；
 * - 越界字段（libraryCatalog/callNumber 等）直接抛 `FieldOwnershipError`。
 */

import { TaskCancelledError, isAborted } from '../../core/cancellation.js';
import { failureFrom } from '../../core/failure.js';
import { MIN_ABSTRACT_CHARACTERS } from '../../contracts/abstract.js';
import { createProviderError } from '../../contracts/errors.js';
import {
  AUTO_WRITE_CONFIDENCE,
  itemRefKey,
  type ItemRef,
  type JournalIdentity,
  type WorkIdentity,
} from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { WorkAffiliation } from '../../contracts/affiliation.js';
import { mergeJournalMetrics, sameJournal } from '../../contracts/journal-cache.js';
import type { AffiliationStore, MetadataFillOutcome, StateMarker, StateMarkerStore, StoredAffiliation, StoredCitationSummary } from '../../contracts/storage.js';
import type { NoteVariant } from '../../contracts/notes.js';
import { createProvenance, type Provenance } from '../../contracts/provenance.js';
import { cancelled, failed, notFound, partial, succeeded, type ProviderResult } from '../../contracts/results.js';
import type { IdentityService } from '../../contracts/services.js';
import {
  FIELD_OWNERSHIP,
  STORAGE_RECORD_KINDS,
  normalizeNoteVariants,
  type ExtraFieldStore,
  type HistoryEntry,
  type ItemAddOutcome,
  type MigrationReport,
  type StorageExport,
  type StorageExportRecord,
  type StorageRecordKind,
  type StorageService,
  type StoredAbstract,
  type StoredCitationGraph,
  type StoredMetricSet,
  type StoredNoteSet,
  type TagRemovalPlan,
  type WriteOutcome,
} from '../../contracts/storage.js';
import {
  RECORD_SCHEMA_VERSION,
  STORAGE_SCHEMA_VERSION,
  deepEqual,
  recordContentEqual,
  type StorageBackend,
  type StoredRecordEnvelope,
  type TagSnapshot,
  type UndoRecord,
} from './backend.js';
import {
  normalizeArxivId,
  normalizeDoi,
  normalizeOpenAlexId,
  normalizePmid,
  normalizeSemanticScholarId,
  type IdentifierQuery,
} from './doi.js';
import { FieldOwnershipError, assertNoForbiddenFields, assertNoForbiddenFieldsCooperatively } from './guards.js';
import { buildJournalIdentity, buildWorkIdentity, compareIdentity, strongIdentifierFields, workIdentityKey } from './identity.js';
import type { JournalAliasTable } from './issn.js';
import { compareVersions, createStorageMigrations, upgradeRecordPayload } from './migrations.js';
import { cleanText } from './text.js';
import { citationGraphPending } from '../../contracts/citations.js';
import {isDoiCitationCache,decodeCitationCache,citationCacheSummary} from './citation-cache.js';
import type { ZoteroItemRecord, ZoteroLibraryReader, ZoteroWriter } from './zotero.js';

export interface AuditIdentity {
  actor: HistoryEntry['actor'];
  clientId: string | null;
  requestId: string | null;
}

function assertAffiliation(value: WorkAffiliation): void {
  if (!value || !Array.isArray(value.institutions) || !Array.isArray(value.countries) || !Array.isArray(value.evidence) || typeof value.manualEdited !== 'boolean') throw new TypeError('机构记录结构无效');
  for (const record of value.institutions) {
    if (!record || typeof record.institutionName !== 'string' || !record.institutionName.trim()) throw new TypeError('机构名称缺失');
    assertProvenance(record.provenance, '机构');
  }
  if (!value.countries.every(country => typeof country === 'string')) throw new TypeError('国家记录结构无效');
}

export interface StorageServiceOptions {
  reader: ZoteroLibraryReader;
  writer: ZoteroWriter;
  backend: StorageBackend;
  aliasTable?: JournalAliasTable;
  /** 审计身份；requestId 缺省时用 ctx.jobId。 */
  audit?: Partial<AuditIdentity>;
  /** 新建条目与全库标签操作的缺省文库。 */
  defaultLibraryId?: number | null;
  /** 全库标签操作涉及的文库；缺省取 reader.libraryIds()。 */
  libraryIds?: number[];
  /** 插件写入标签的命名空间；null 表示不限制。默认 'pe/'。 */
  tagNamespace?: string | null;
  /** 摘要写入的目标字段，只允许 abstractNote。 */
  abstractField?: string;
  /**
   * 当前启用的引文来源 id（同步读取设置，缺省表示不限制）。
   *
   * 待续抓（单元格的「+」）只按**现在还能用**的来源判断：用户停用某个来源后，
   * 它留下的旧覆盖记录不该继续让条目显示「+」，更不该每次补全都去重试。
   */
  activeCitationProviders?: () => readonly string[] | null;
}

export interface IdentityServiceOptions {
  reader: ZoteroLibraryReader;
  aliasTable?: JournalAliasTable;
}

export interface StorageServices {
  storage: StorageService;
  identity: IdentityService;
}

let undoSequence = 0;
let operationSequence = 0;

/**
 * 记录级写入超过这个大小就不再保存撤销快照。
 *
 * 快照要复制写入前后的两份完整载荷；引文关系图单份就几十 KB，真实使用一周攒出 9.8 MB
 * 无人使用的副本。丢掉这类快照只意味着「这类写入不可撤销」（本来也没有撤销入口），
 * 业务数据与审计历史都不受影响。
 */
const MAX_UNDO_SNAPSHOT_BYTES = 64 * 1024;

function newUndoToken(): string {
  undoSequence += 1;
  return `undo-${Date.now().toString(36)}-${String(undoSequence).padStart(4, '0')}`;
}

function itemScope(ref: ItemRef): string {
  return `item:${ref.libraryId}/${ref.itemKey}`;
}

function recordScope(kind: StorageRecordKind, key: string): string {
  return `record:${kind}:${key}`;
}

function asTextOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return String(value).trim() ? String(value) : null;
}

function sameText(left: string | null, right: string | null): boolean {
  return (left ?? '').trim() === (right ?? '').trim();
}

function previewOf(value: string | null, limit = 240): string {
  if (value === null) return '（空）';
  const compact = value.replace(/\s+/g, ' ').trim();
  return compact.length > limit ? `${compact.slice(0, limit)}…` : compact;
}

function writtenOutcome(fields: string[], undoToken: string | null): WriteOutcome {
  return { status: 'written', writtenFields: fields, reason: null, conflictPreview: null, undoToken };
}

function skippedOutcome(reason: string): WriteOutcome {
  return { status: 'skipped', writtenFields: [], reason, conflictPreview: null, undoToken: null };
}

function deniedOutcome(reason: string): WriteOutcome {
  return { status: 'denied', writtenFields: [], reason, conflictPreview: null, undoToken: null };
}

function conflictOutcome(current: string | null, next: string): WriteOutcome {
  return {
    status: 'conflict',
    writtenFields: [],
    reason: '写入前的值与预览时不一致，条目可能已被修改；本次未写入',
    conflictPreview: `当前值：${previewOf(current)}；拟写入：${previewOf(next)}`,
    undoToken: null,
  };
}

function deniedAdd(reason: string): ItemAddOutcome {
  return { status: 'denied', item: null, reason, undoToken: null };
}

function localProvenance(ctx: JobContext, method: string, note: string | null = null): Provenance {
  return createProvenance({ provider: 'plugin-storage', sourceUrl: null, fetchedAt: ctx.now(), method, note });
}

/** 校验外部来源记录：缺少 provider 或抓取时间不是 ISO 8601 时直接拒绝。 */
function assertProvenance(value: Provenance | null | undefined, label: string): void {
  if (!value) throw new TypeError(`${label} 缺少来源信息`);
  if (!value.provider.trim()) throw new TypeError(`${label} 来源标识为空`);
  createProvenance({
    provider: value.provider,
    sourceUrl: value.sourceUrl,
    fetchedAt: value.fetchedAt,
    schemaVersion: value.schemaVersion,
    method: value.method,
    note: value.note,
  });
}

function readFieldText(record: ZoteroItemRecord | null, field: string): string | null {
  if (!record) return null;
  return asTextOrNull(record.fields[field]);
}

function sameTagList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((tag, index) => tag === sortedRight[index]);
}

function fieldsMatchSnapshot(record: ZoteroItemRecord, snapshot: Record<string, string | null> | null): boolean {
  if (!snapshot) return true;
  return Object.entries(snapshot).every(([field, value]) => sameText(record.fields[field] ?? null, value));
}

const EXTRA_LINE_PATTERN = /^\s*([A-Za-z][A-Za-z0-9 _-]*?)\s*[:：]\s*(.*)$/;
const EXTRA_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9 _-]*$/;

function splitExtraLines(text: string | null): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

function extraLineKey(line: string): string | null {
  const match = EXTRA_LINE_PATTERN.exec(line);
  if (!match) return null;
  const key = (match[1] ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return key || null;
}

function extraLineValue(line: string): string | null {
  const match = EXTRA_LINE_PATTERN.exec(line);
  if (!match) return null;
  return (match[2] ?? '').trim();
}

/** 按行查找 `键: 值`，不依赖行号（Linter 等插件会重排 extra）。 */
function findExtraLineIndex(lines: readonly string[], key: string): number {
  const target = key.trim().toLowerCase().replace(/\s+/g, ' ');
  return lines.findIndex((line) => extraLineKey(line) === target);
}

function graphRecordKey(identity: WorkIdentity, direction: StoredCitationGraph['direction']): string | null {
  const key = workIdentityKey(identity);
  return key ? `${key}|${direction}` : null;
}

/** 新建条目的字段：缺失项不写，避免把 null 当成 0/空串写进 Zotero。 */
function buildNewItemFields(identity: WorkIdentity): Record<string, string | null> {
  const fields: Record<string, string | null> = {};
  if (identity.title) fields.title = identity.title;
  if (identity.doi) fields.DOI = identity.doi;
  if (identity.year !== null) fields.date = String(identity.year);
  if (identity.journal.title) fields.publicationTitle = identity.journal.title;
  if (identity.journal.issn) fields.ISSN = identity.journal.issn;
  const extraLines: string[] = [];
  if (identity.pmid) extraLines.push(`PMID: ${identity.pmid}`);
  if (identity.arxivId) extraLines.push(`arXiv: ${identity.arxivId}`);
  if (identity.openAlexId) extraLines.push(`OpenAlex: ${identity.openAlexId}`);
  if (identity.semanticScholarId) extraLines.push(`Semantic Scholar: ${identity.semanticScholarId}`);
  if (identity.journal.issnL) extraLines.push(`ISSN-L: ${identity.journal.issnL}`);
  if (extraLines.length) fields.extra = extraLines.join('\n');
  return fields;
}

function creatorsFromAuthors(authors: readonly string[]): Array<{
  firstName: string | null;
  lastName: string | null;
  name: string | null;
  creatorType: string;
}> {
  return authors.map((author) => {
    const trimmed = String(author ?? '').trim();
    if (trimmed.includes(',')) {
      const [last, first] = trimmed.split(',');
      return {
        firstName: cleanText(first ?? null),
        lastName: cleanText(last ?? null),
        name: null,
        creatorType: 'author',
      };
    }
    const parts = trimmed.split(/\s+/).filter((part) => part.length > 0);
    if (parts.length > 1) {
      return {
        firstName: parts.slice(0, -1).join(' '),
        lastName: parts[parts.length - 1] ?? null,
        name: null,
        creatorType: 'author',
      };
    }
    return { firstName: null, lastName: null, name: trimmed || null, creatorType: 'author' };
  });
}

export function createStorageService(options: StorageServiceOptions): StorageService {
  const { reader, writer, backend } = options;
  const journalTokens = (journal: JournalIdentity): string[] => [
    ...[journal.issn, journal.issnL].filter((value): value is string => Boolean(value)).map(value => value.replace(/[^0-9X]/gi, '').toUpperCase()).filter(value => /^\d{7}[\dX]$/.test(value)).map(value => `i:${value}`),
    ...[journal.title, ...journal.aliases].filter((value): value is string => Boolean(value?.trim())).map(value => `n:${value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()}`),
  ];
  let metricSnapshot: { revision: number | undefined; records: StoredRecordEnvelope[]; index: Map<string, Set<number>> } | undefined;
  const metricRecords = async (key: string, journal: JournalIdentity | undefined): Promise<StoredRecordEnvelope[]> => {
    const revision = backend.metricsRevision;
    let snapshot = metricSnapshot;
    if (!snapshot || revision === undefined || snapshot.revision !== revision) {
      const records = await backend.listRecords('metrics');
      const index = new Map<string, Set<number>>();
      records.forEach((record, position) => {
        const value = record.payload as StoredMetricSet;
        const identity = value.journal ?? value.metrics?.[0]?.journal;
        for (const token of [`k:${record.key}`, ...(identity ? journalTokens(identity) : [])]) {
          const positions = index.get(token) ?? new Set<number>(); positions.add(position); index.set(token, positions);
        }
      });
      snapshot = { revision, records, index };
      if (revision !== undefined && backend.metricsRevision === revision) metricSnapshot = snapshot;
    }
    const keys = [`k:${key}`, ...(journal ? journalTokens(journal) : [])];
    return [...new Set(keys.flatMap(token => [...(snapshot.index.get(token) ?? [])]))].sort((a, b) => a - b).map(position => snapshot.records[position]!);
  };
  const aliasTable = options.aliasTable;
  const abstractField = options.abstractField ?? FIELD_OWNERSHIP.abstract;
  if (abstractField !== FIELD_OWNERSHIP.abstract) {
    throw new FieldOwnershipError(
      `摘要只能写入 ${FIELD_OWNERSHIP.abstract}，收到 ${abstractField}`,
      abstractField,
    );
  }
  const tagNamespace = options.tagNamespace === undefined ? 'pe/' : options.tagNamespace;
  const audit: AuditIdentity = {
    actor: options.audit?.actor ?? 'plugin',
    clientId: options.audit?.clientId ?? null,
    requestId: options.audit?.requestId ?? null,
  };

  const auditFor = (ctx: JobContext): AuditIdentity & { operationId: string } => {
    operationSequence += 1;
    return {
      actor: audit.actor,
      clientId: audit.clientId,
      requestId: audit.requestId ?? ctx.jobId,
      operationId: `${ctx.jobId}#${String(operationSequence).padStart(4, '0')}`,
    };
  };

  /**
   * 按「当前启用的引文来源」重算待续抓（「+」）。
   *
   * 覆盖记录是历史：某个来源停用后仍留在记录里。若继续按它算 pending，
   * 条目会永远显示「+」，每次补全还会去重试一个已经不用的来源。
   * 未提供启用列表时保持原样，兼容旧调用方。
   */
  const withActiveCitationProviders = (summary: StoredCitationSummary): StoredCitationSummary => {
    const providers = options.activeCitationProviders?.();
    if (!providers) return summary;
    const active = new Set(providers);
    const coverage = (summary.coverage ?? []).filter(value => active.has(value.provider));
    if (!coverage.length) return { ...summary, pending: false };
    return {
      ...summary,
      pending: citationGraphPending({
        counts: summary.counts,
        coverage,
        edges: new Array(summary.edgeCount ?? 0).fill(null) as readonly unknown[],
      }),
    };
  };

  const historyEntry = (
    ctx: JobContext,
    identity: AuditIdentity & { operationId: string },
    action: string,
    field: string | null,
    previousValue: string | null,
    newValue: string | null,
    undoToken: string | null,
  ): HistoryEntry => ({
    at: ctx.now(),
    action,
    field,
    previousValue,
    newValue,
    undoToken,
    actor: identity.actor,
    clientId: identity.clientId,
    requestId: identity.requestId,
    operationId: identity.operationId,
  });

  const run = async <T>(
    provider: string,
    ctx: JobContext,
    body: () => Promise<ProviderResult<T>>,
  ): Promise<ProviderResult<T>> => {
    if (isAborted(ctx.signal)) return cancelled<T>();
    try {
      return await body();
    } catch (error) {
      if (error instanceof TaskCancelledError) return cancelled<T>();
      if (error instanceof FieldOwnershipError) throw error;
      ctx.logger.error(`${provider} 操作失败`, {
        error: error instanceof Error ? error.message : String(error),
      });
      return failed<T>(failureFrom(error, provider));
    }
  };

  const baseUndo = (
    undoToken: string,
    kind: UndoRecord['kind'],
    identity: AuditIdentity & { operationId: string },
    createdAt: string,
  ): UndoRecord => ({
    undoToken,
    kind,
    createdAt,
    item: null,
    field: null,
    previousValue: null,
    nextValue: null,
    recordKind: null,
    recordKey: null,
    previousRecord: null,
    nextRecord: null,
    tag: null,
    tagSnapshots: [],
    createdItem: null,
    itemSnapshot: null,
    collection: null,
    actor: identity.actor,
    clientId: identity.clientId,
    requestId: identity.requestId,
    operationId: identity.operationId,
    consumedAt: null,
  });

  const persistRecord = async (input: {
    kind: StorageRecordKind;
    key: string;
    payload: unknown;
    ctx: JobContext;
    identity: AuditIdentity & { operationId: string };
    action: string;
    field?: string | null;
    previousValue?: string | null;
    nextValue?: string | null;
  }): Promise<string | null> => {
    const nextRecord: StoredRecordEnvelope = {
      kind: input.kind,
      key: input.key,
      schemaVersion: RECORD_SCHEMA_VERSION,
      payload: input.payload,
      updatedAt: input.ctx.now(),
    };
    /**
     * 撤销快照要复制「写入前 / 写入后」两份完整记录；引文关系图动辄几十 KB，
     * 一次抓取就能攒出十几 MB 的废副本，而目前没有任何界面或 Agent 会撤销这类写入。
     * 所以超过阈值的大记录不再存快照：`undoToken` 返回 null（明确告知不可撤销），
     * 审计历史照常记录动作与请求号。
     */
    const snapshotSize = (value: unknown): number => {
      try {
        return JSON.stringify(value)?.length ?? 0;
      } catch {
        return Number.POSITIVE_INFINITY;
      }
    };
    const canSnapshot = backend.canSnapshotRecord
      ? await backend.canSnapshotRecord(input.kind, input.key, input.payload, MAX_UNDO_SNAPSHOT_BYTES)
      : null;
    const previousRecord = canSnapshot === false ? null : await backend.getRecord(input.kind, input.key);
    const tooLargeForUndo = canSnapshot !== null ? !canSnapshot :
      snapshotSize(nextRecord.payload) > MAX_UNDO_SNAPSHOT_BYTES ||
      (previousRecord !== null && snapshotSize(previousRecord.payload) > MAX_UNDO_SNAPSHOT_BYTES);
    await backend.putRecord(nextRecord);
    const undoToken = tooLargeForUndo ? null : newUndoToken();
    if (undoToken) {
      const undoRecord = baseUndo(undoToken, 'record', input.identity, input.ctx.now());
      undoRecord.recordKind = input.kind;
      undoRecord.recordKey = input.key;
      undoRecord.previousRecord = previousRecord;
      undoRecord.nextRecord = nextRecord;
      undoRecord.field = input.field ?? null;
      undoRecord.previousValue = input.previousValue ?? null;
      undoRecord.nextValue = input.nextValue ?? null;
      await backend.putUndo(undoRecord);
    }
    await backend.appendHistory(
      recordScope(input.kind, input.key),
      historyEntry(
        input.ctx,
        input.identity,
        input.action,
        input.field ?? null,
        input.previousValue ?? null,
        input.nextValue ?? null,
        undoToken,
      ),
    );
    return undoToken;
  };

  const resolveTargetLibrary = async (explicit: number | null): Promise<number | null> => {
    if (explicit !== null) return explicit;
    if (options.defaultLibraryId !== undefined && options.defaultLibraryId !== null) return options.defaultLibraryId;
    if (options.libraryIds?.length) return options.libraryIds[0] ?? null;
    const ids = await reader.libraryIds();
    for (const id of ids) {
      if (!(await reader.isReadOnly(id))) return id;
    }
    return ids[0] ?? null;
  };

  const resolveWork = (record: ZoteroItemRecord, ctx: JobContext): ProviderResult<WorkIdentity> => {
    const built = buildWorkIdentity(record, aliasTable);
    const provenance = localProvenance(ctx, 'zotero-item');
    if (built.conflicts.length) {
      const note = `标识冲突，需人工复核：${built.conflicts.join('；')}`;
      ctx.logger.warn('身份解析发现冲突', { item: itemRefKey(record.ref), conflicts: built.conflicts });
      return partial(built.identity, provenance, note);
    }
    return succeeded(built.identity, provenance);
  };

  const service: StorageService = {
    async resolveIdentity(ref, ctx) {
      return run('storage', ctx, async () => {
        const record = await reader.getItem(ref);
        if (!record) return notFound<WorkIdentity>([], '条目不在库中');
        return resolveWork(record, ctx);
      });
    },

    async splitMismatchedPdf(request,ctx){
      return run('storage',ctx,async()=>{
        if(!request.userConfirmed)return notFound<ItemRef>([],'用户未确认，不拆分');
        if(ctx.signal.aborted)return cancelled<ItemRef>();
        const parent=await reader.getItem(request.item);
        if(!parent||await reader.isReadOnly(request.item.libraryId)||request.attachment.libraryId!==request.item.libraryId)return notFound<ItemRef>([],'条目不可写或PDF不在同一文库');
        if((parent.fields.title??'').trim()!==request.expectedTitle.trim())return notFound<ItemRef>([],'确认后条目题名已改变，未拆分');
        const title=request.pdfTitle.trim();if(title.length<1||!writer.splitPdfAttachment)return notFound<ItemRef>([],'PDF题名缺失或拆分通道不可用');
        const doi=request.pdfDoi?normalizeDoi(request.pdfDoi):null;
        if(ctx.signal.aborted)return cancelled<ItemRef>();
        const item=await writer.splitPdfAttachment(request.item,request.attachment,title,doi,ctx);
        await backend.appendHistory(itemScope(request.item),historyEntry(ctx,auditFor(ctx),'split_pdf_attachment','attachment',request.attachment.itemKey,item.itemKey,null));
        return succeeded(item,localProvenance(ctx,'user-confirmed-pdf-split'));
      });
    },

    async readAbstract(ref, ctx) {
      return run('storage', ctx, async () => {
        const record = await reader.getItem(ref);
        if (!record) return notFound<StoredAbstract>([], '条目不在库中');
        const key = itemRefKey(ref);
        const stored = key ? await backend.getRecord('abstract', key) : null;
        const storedPayload = stored?.payload as StoredAbstract | null;
        const text = readFieldText(record, abstractField);
        return succeeded<StoredAbstract>(
          {
            text,
            provenance: storedPayload?.provenance ?? null,
            schemaVersion: stored?.schemaVersion ?? RECORD_SCHEMA_VERSION,
          },
          localProvenance(ctx, 'zotero-item'),
        );
      });
    },

    /**
     * 回填书目字段：只写空值。
     *
     * 为什么需要：通过 DOI 新建条目时只写 `title + DOI`，得到"瘦条目"——
     * 期刊/年份/作者全空，`resolveJournal()` 也就查不到刊，连期刊指标都缺。
     * 这里逐字段重新读取比对，非空一律跳过，所以可以整批跑而不覆盖用户编辑。
     */
    async fillItemMetadata(request, ctx) {
      return run('storage', ctx, async () => {
        const record = await reader.getItem(request.item);
        if (!record) return notFound<MetadataFillOutcome>([], '条目不在库中');
        const provenance = localProvenance(ctx, 'fill-metadata');
        if (await reader.isReadOnly(request.item.libraryId)) {
          return succeeded<MetadataFillOutcome>(
            { writtenFields: [], writtenCreators: 0, skippedFields: [] },
            provenance,
          );
        }
        const identity = auditFor(ctx);
        const writtenFields: string[] = [];
        const skippedFields: string[] = [];
        let creatorFailure: string | null = null;
        const skippedReasons: string[] = [];
        for (const [field, raw] of Object.entries(request.fields ?? {})) {
          const value = typeof raw === 'string' ? raw.trim() : '';
          if (!value) continue;
          const current = record.fields[field];
          if (typeof current === 'string' && current.trim()) {
            skippedFields.push(field);
            continue;
          }
          try {
            await writer.setField(request.item, field, value);
          } catch (error) {
            // 字段对当前条目类型不合法（如把 publicationTitle 写给 book）：跳过，不影响其它字段。
            skippedFields.push(field);
            skippedReasons.push(`${field}: ${error instanceof Error ? error.message : String(error)}`);
            continue;
          }
          const undoToken = newUndoToken();
          const undoRecord = baseUndo(undoToken, 'field', identity, ctx.now());
          undoRecord.item = { ...request.item };
          undoRecord.field = field;
          undoRecord.previousValue = typeof current === 'string' ? current : null;
          undoRecord.nextValue = value;
          await backend.putUndo(undoRecord);
          await backend.appendHistory(
            itemScope(request.item),
            historyEntry(ctx, identity, 'fill_metadata', field, current ?? null, value, undoToken),
          );
          writtenFields.push(field);
        }

        let writtenCreators = 0;
        if (request.creators?.length) {
          // 只在条目原本没有作者时写入：有作者说明是用户或其它工具填过，不覆盖。
          if (record.creators.length || !writer.setCreators) {
            skippedFields.push('creators');
          } else {
            try {
              await writer.setCreators(
                request.item,
                request.creators.map((creator) => ({ ...creator, creatorType: 'author' })),
              );
              writtenCreators = request.creators.length;
            } catch (error) {
              // 字段已经写成功，不能因为作者失败就把整条判成失败。
              skippedFields.push('creators');
              creatorFailure = error instanceof Error ? error.message : String(error);
            }
          }
        }

        const notes = [creatorFailure, ...skippedReasons].filter((entry): entry is string => Boolean(entry));
        return {
          ...succeeded<MetadataFillOutcome>({ writtenFields, writtenCreators, skippedFields }, provenance),
          note: notes.length ? notes.join('；') : null,
        } as ReturnType<typeof succeeded<MetadataFillOutcome>>;
      });
    },

    async writeAbstract(request, ctx) {
      return run('storage', ctx, async () => {
        const record = await reader.getItem(request.item);
        if (!record) return notFound<WriteOutcome>([], '条目不在库中');
        const provenance = localProvenance(ctx, 'write-abstract');
        if (await reader.isReadOnly(request.item.libraryId)) {
          return succeeded(deniedOutcome(`文库 ${request.item.libraryId} 为只读，未写入摘要`), provenance);
        }

        const built = buildWorkIdentity(record, aliasTable);
        if (built.conflicts.length) {
          return failed<WriteOutcome>(
            createProviderError({
              message: `条目标识冲突，拒绝写入摘要：${built.conflicts.join('；')}`,
              identityMismatch: true,
              provider: 'storage',
            }),
          );
        }
        const provenanceDois = [
          ...(request.provenance.sourceUrl ? [normalizeDoi(request.provenance.sourceUrl)] : []),
          ...(request.provenance.note ? [normalizeDoi(request.provenance.note)] : []),
        ].filter((doi): doi is string => doi !== null);
        const itemDoi = built.identity.doi;
        if (itemDoi && provenanceDois.length && !provenanceDois.includes(itemDoi)) {
          return failed<WriteOutcome>(
            createProviderError({
              message: `来源标识 ${provenanceDois.join(', ')} 与条目 DOI ${itemDoi} 不一致，已拒绝写入`,
              identityMismatch: true,
              provider: request.provenance.provider,
            }),
          );
        }

        const current = readFieldText(record, abstractField);
        const expected = asTextOrNull(request.expectedCurrentValue);
        const text = request.text.trim();
        if (!text) return succeeded(skippedOutcome('候选摘要为空，未写入'), provenance);
        if (!sameText(current, expected)) return succeeded(conflictOutcome(current, text), provenance);
        if (current !== null && sameText(current, text)) {
          return succeeded(skippedOutcome('摘要内容与当前值相同，无需写入'), provenance);
        }
        if (current !== null && !request.userConfirmed) {
          return succeeded(skippedOutcome('条目已有摘要且未经用户确认，保留原值'), provenance);
        }
        const minimum = request.userConfirmed && request.provenance.method === 'manual-paste' ? 1 : MIN_ABSTRACT_CHARACTERS;
        if (text.length < minimum) {
          return succeeded(
            skippedOutcome(`候选摘要只有 ${text.length} 字符，少于最低 ${minimum} 字符`),
            provenance,
          );
        }

        const key = itemRefKey(request.item);
        if (!key) return failed<WriteOutcome>(createProviderError({ message: '缺少条目键', provider: 'storage' }));
        const previousRecord = await backend.getRecord('abstract', key);
        const identity = auditFor(ctx);
        const undoToken = newUndoToken();

        await writer.setField(request.item, abstractField, text);
        const nextRecord: StoredRecordEnvelope = {
          kind: 'abstract',
          key,
          schemaVersion: RECORD_SCHEMA_VERSION,
          payload: {
            text,
            provenance: request.provenance,
            schemaVersion: RECORD_SCHEMA_VERSION,
          } satisfies StoredAbstract,
          updatedAt: ctx.now(),
        };
        await backend.putRecord(nextRecord);

        const undoRecord = baseUndo(undoToken, 'field', identity, ctx.now());
        undoRecord.item = { ...request.item };
        undoRecord.field = abstractField;
        undoRecord.previousValue = current;
        undoRecord.nextValue = text;
        undoRecord.recordKind = 'abstract';
        undoRecord.recordKey = key;
        undoRecord.previousRecord = previousRecord;
        undoRecord.nextRecord = nextRecord;
        await backend.putUndo(undoRecord);
        await backend.appendHistory(
          itemScope(request.item),
          historyEntry(ctx, identity, 'write_abstract', abstractField, current, text, undoToken),
        );
        return succeeded(writtenOutcome([abstractField], undoToken), provenance);
      });
    },

    async writeNote(item, note, ctx) {
      return run('storage', ctx, async () => {
        const record = await reader.getItem(item);
        if (!record) return notFound<WriteOutcome>([], '条目不在库中');
        assertNoForbiddenFields(note, 'AI 简记', [FIELD_OWNERSHIP.abstract]);
        createProvenance({ provider: note.model || 'ai', fetchedAt: note.generatedAt, method: 'ai-note' });

        const key = itemRefKey(item);
        if (!key) return failed<WriteOutcome>(createProviderError({ message: '缺少条目键', provider: 'storage' }));
        const existingRecord = await backend.getRecord('ai_note', key);
        const existing = existingRecord?.payload as StoredNoteSet | null;
        const variants: NoteVariant[] = existing?.variants ? normalizeNoteVariants(existing.variants) : [];
        const incoming: NoteVariant = { variant: 'ai_generated', note, editedAt: null };
        const identityOf = (value: NoteVariant): string =>
          `${value.note.model}|${value.note.promptVersion}|${value.note.materialHash}`;
        // 只覆盖同材料的 AI 生成版；用户编辑版保持不动。
        const index = variants.findIndex(
          (variant) => variant.variant === 'ai_generated' && identityOf(variant) === identityOf(incoming),
        );
        if (index >= 0 && deepEqual(variants[index]?.note, note)) {
          return succeeded(skippedOutcome('相同简记已存在，未重复写入'), localProvenance(ctx, 'write-note'));
        }
        const previousValue = index >= 0 ? (variants[index]?.note.oneLine ?? null) : null;
        if (index >= 0) variants[index] = incoming;
        else variants.push(incoming);

        const identity = auditFor(ctx);
        const undoToken = await persistRecord({
          kind: 'ai_note',
          key,
          payload: { item, variants, schemaVersion: RECORD_SCHEMA_VERSION } satisfies StoredNoteSet,
          ctx,
          identity,
          action: 'write_note',
          field: 'ai_note',
          previousValue,
          nextValue: note.oneLine,
        });
        await backend.appendHistory(
          itemScope(item),
          historyEntry(ctx, identity, 'write_note', 'ai_note', previousValue, note.oneLine, undoToken),
        );
        return succeeded(writtenOutcome([], undoToken), localProvenance(ctx, 'write-note'));
      });
    },

    async readNotes(item, ctx) {
      return run('storage', ctx, async () => {
        const record = await reader.getItem(item);
        if (!record) return notFound<StoredNoteSet>([], '条目不在库中');
        const key = itemRefKey(item);
        const stored = key ? await backend.getRecord('ai_note', key) : null;
        if (!stored) return notFound<StoredNoteSet>([], '尚无 AI 简记');
        const payload = stored.payload as StoredNoteSet;
        return succeeded<StoredNoteSet>(
          { item, variants: normalizeNoteVariants(payload.variants), schemaVersion: stored.schemaVersion },
          localProvenance(ctx, 'plugin-storage'),
        );
      });
    },

    async writeTags(item, tags, ctx) {
      return run('storage', ctx, async () => {
        const record = await reader.getItem(item);
        if (!record) return notFound<WriteOutcome>([], '条目不在库中');
        const provenance = localProvenance(ctx, 'write-tags');
        if (await reader.isReadOnly(item.libraryId)) {
          return succeeded(deniedOutcome(`文库 ${item.libraryId} 为只读，未写入标签`), provenance);
        }
        const normalized: string[] = [];
        for (const tag of tags) {
          const value = tag.trim();
          if (!value) continue;
          if (tagNamespace && !value.startsWith(tagNamespace)) {
            return succeeded(
              deniedOutcome(`标签 ${value} 不在 ${tagNamespace} 命名空间内，拒绝写入`),
              provenance,
            );
          }
          if (!normalized.includes(value)) normalized.push(value);
        }
        if (!normalized.length) return succeeded(skippedOutcome('没有可写入的标签'), provenance);
        const current = [...record.tags];
        const missing = normalized.filter((tag) => !current.includes(tag));
        if (!missing.length) return succeeded(skippedOutcome('标签已存在，无需重复写入'), provenance);

        const identity = auditFor(ctx);
        const undoToken = newUndoToken();
        const nextTags = [...current, ...missing];
        await writer.addTags(item, missing);
        const undoRecord = baseUndo(undoToken, 'tags', identity, ctx.now());
        undoRecord.item = { ...item };
        undoRecord.tag = null;
        undoRecord.tagSnapshots = [{ item: { ...item }, previousTags: current, nextTags }];
        await backend.putUndo(undoRecord);
        await backend.appendHistory(
          itemScope(item),
          historyEntry(ctx, identity, 'write_tags', 'tags', current.join(','), nextTags.join(','), undoToken),
        );
        return succeeded(writtenOutcome(['tags'], undoToken), provenance);
      });
    },

    async readCitationSummary(identity, direction, ctx) {
      return run('storage', ctx, async () => {
        const key = graphRecordKey(identity, direction);
        if (!key) return notFound([], '身份不足');
        if (backend.getCitationSummary) {
          const summary = await backend.getCitationSummary(key);
          return summary
            ? succeeded(withActiveCitationProviders(summary), localProvenance(ctx, 'citation-summary'))
            : notFound([], '尚无引文缓存');
        }
        const record = await backend.getRecord('citations', key);
        if (!record) return notFound([], '尚无引文缓存');
        if(isDoiCitationCache(record.payload))return succeeded(withActiveCitationProviders(citationCacheSummary(record.payload)),localProvenance(ctx,'citation-summary'));
        const {edges, ...graph} = record.payload as StoredCitationGraph;
        return succeeded(withActiveCitationProviders({...graph, count: graph.counts.find(value => value.count !== null)?.count ?? null, edgeCount: edges.length, pending: citationGraphPending({...graph, edges})}), localProvenance(ctx, 'citation-summary'));
      });
    },
    ...(backend.appendCitationPage ? { async appendCitationPage(graph: StoredCitationGraph, ctx: JobContext) {
      return run('storage', ctx, async () => {
        await assertNoForbiddenFieldsCooperatively(graph, '引文页', [FIELD_OWNERSHIP.abstract], ctx.signal);
        for (const edge of graph.edges) assertProvenance(edge.provenance, '引文边');
        for (const count of graph.counts) { if (!count.provider.trim()) throw Error('引文计数缺少来源'); createProvenance({provider:count.provider,fetchedAt:count.fetchedAt}); }
        const key = graphRecordKey(graph.identity, graph.direction);
        if (!key) return notFound([], '身份不足');
        const result = await backend.appendCitationPage!({kind:'citations',key,payload:graph,schemaVersion:RECORD_SCHEMA_VERSION,updatedAt:ctx.now()}, recordScope('citations',key), historyEntry(ctx,auditFor(ctx),'checkpoint_citations','citations',null,String(graph.edges.length),null));
        return succeeded(result, localProvenance(ctx, 'checkpoint-page'));
      });
    } } : {}),
    async readCitationGraph(identity, direction, ctx) {
      return run('storage', ctx, async () => {
        const key = graphRecordKey(identity, direction);
        if (!key) return notFound<StoredCitationGraph>([], '身份不足，无法定位已保存的引文图');
        const stored = await backend.getRecord('citations', key);
        if (!stored) return notFound<StoredCitationGraph>([], `尚无 ${direction} 方向的引文图`);
        return succeeded<StoredCitationGraph>(isDoiCitationCache(stored.payload)?decodeCitationCache(stored.payload):stored.payload as StoredCitationGraph, localProvenance(ctx, 'plugin-storage'));
      });
    },

    async writeCitationGraph(graph, ctx, options) {
      return run('storage', ctx, async () => {
        await assertNoForbiddenFieldsCooperatively(graph, '引文图', [FIELD_OWNERSHIP.abstract], ctx.signal);
        for (const [index, edge] of graph.edges.entries()) {
          assertProvenance(edge.provenance, '引文边');
          if (index % 256 === 255) await new Promise<void>(resolve => setTimeout(resolve, 0));
          if (ctx.signal.aborted) return cancelled<WriteOutcome>();
        }
        for (const count of graph.counts) {
          if (!count.provider.trim()) throw new TypeError('引文计数缺少来源标识');
          createProvenance({ provider: count.provider, fetchedAt: count.fetchedAt });
        }
        const key = graphRecordKey(graph.identity, graph.direction);
        if (!key) return succeeded(skippedOutcome('身份不足（缺少强标识与题名），未保存引文图'), localProvenance(ctx, 'write-citations'));
        const identity = auditFor(ctx);
        const matches = backend.recordPayloadMatches
          ? await backend.recordPayloadMatches('citations', key, graph)
          : await backend.getRecord('citations', key).then(previous => Boolean(previous && JSON.stringify(previous.payload) === JSON.stringify(graph)));
        if (matches) return succeeded(skippedOutcome('引文记录未变化'), localProvenance(ctx, 'write-citations'));
        if (options?.checkpoint) {
          await backend.putRecord({kind:'citations',key,payload:graph,schemaVersion:RECORD_SCHEMA_VERSION,updatedAt:ctx.now()});
          await backend.appendHistory(recordScope('citations',key),historyEntry(ctx,identity,'checkpoint_citations','citations',null,String(graph.edges.length),null));
          return succeeded(writtenOutcome([], null), localProvenance(ctx,'checkpoint-citations'));
        }
        const undoToken = await persistRecord({
          kind: 'citations',
          key,
          payload: graph,
          ctx,
          identity,
          action: 'write_citations',
        });
        return succeeded(writtenOutcome([], undoToken), localProvenance(ctx, 'write-citations'));
      });
    },

    async writeMetrics(metrics, ctx) {
      return run('storage', ctx, async () => {
        assertNoForbiddenFields(metrics, '期刊指标', [FIELD_OWNERSHIP.abstract]);
        const journalKey = metrics.journalKey.trim();
        if (!journalKey) {
          return failed<WriteOutcome>(
            createProviderError({ message: '期刊指标缺少 journalKey，无法保存', provider: 'storage' }),
          );
        }
        for (const metric of metrics.metrics) assertProvenance(metric.provenance, '期刊指标');
        const journal = metrics.journal ?? metrics.metrics[0]?.journal;
        const records = await metricRecords(journalKey, journal);
        const matches = records.filter(record => {
          const value = record.payload as StoredMetricSet;
          const known = value.journal ?? value.metrics?.[0]?.journal;
          if (record.key === journalKey && journal && known && (journal.issn || journal.issnL) && (known.issn || known.issnL) && !sameJournal(journal, known)) throw new TypeError('期刊 ISSN 与已有条目冲突，未合并');
          return record.key === journalKey || Boolean(journal && known && sameJournal(journal, known));
        });
        const identified = matches.map(record => { const payload = record.payload as StoredMetricSet; return payload.journal ?? payload.metrics[0]?.journal; }).filter((value): value is JournalIdentity => Boolean(value?.issn || value?.issnL));
        if (identified.some(left => identified.some(right => !sameJournal(left, right)))) throw new TypeError('同名期刊存在不同 ISSN，无法唯一匹配，未合并');
        const key = matches.find(record => record.key === journalKey)?.key ?? matches[0]?.key ?? journalKey;
        const merged = mergeJournalMetrics(matches.flatMap(record => (record.payload as StoredMetricSet).metrics), metrics.metrics, true);
        const oldJournal = matches.map(record => (record.payload as StoredMetricSet).journal ?? (record.payload as StoredMetricSet).metrics[0]?.journal).find(Boolean);
        const resolved = journal ? { ...journal, issn: journal.issn ?? oldJournal?.issn ?? null, issnL: journal.issnL ?? oldJournal?.issnL ?? null, title: journal.title ?? oldJournal?.title ?? null, aliases: [...new Set([...(oldJournal?.aliases ?? []), ...journal.aliases])] } : oldJournal;
        const payload: StoredMetricSet = { journalKey: key, ...(resolved ? { journal: resolved } : {}), metrics: merged, schemaVersion: RECORD_SCHEMA_VERSION };
        const previous = matches.find(record => record.key === key);
        if (previous && JSON.stringify(previous.payload) === JSON.stringify(payload)) return succeeded(skippedOutcome('期刊缓存未变化'), localProvenance(ctx, 'write-metrics'));
        const identity = auditFor(ctx);
        const undoToken = await persistRecord({
          kind: 'metrics',
          key,
          payload,
          ctx,
          identity,
          action: 'write_metrics',
        });
        return succeeded(writtenOutcome([], undoToken), localProvenance(ctx, 'write-metrics'));
      });
    },

    async history(ref, ctx) {
      return run('storage', ctx, async () => {
        const record = await reader.getItem(ref);
        if (!record) return notFound<HistoryEntry[]>([], '条目不在库中');
        const entries = await backend.listHistory(itemScope(ref));
        return succeeded(entries, localProvenance(ctx, 'plugin-storage'));
      });
    },

    async undo(undoToken, ctx) {
      return run('storage', ctx, async () => {
        const provenance = localProvenance(ctx, 'undo');
        const undoRecord = await backend.getUndo(undoToken);
        if (!undoRecord) return notFound<WriteOutcome>([], '撤销令牌不存在或已过期');
        if (undoRecord.consumedAt) return succeeded(skippedOutcome('该撤销已执行过'), provenance);
        const identity = auditFor(ctx);

        if (undoRecord.kind === 'field') {
          const item = undoRecord.item;
          if (!item || !undoRecord.field) {
            return succeeded(skippedOutcome('撤销记录不完整，无法执行'), provenance);
          }
          const record = await reader.getItem(item);
          if (!record) return succeeded(skippedOutcome('条目已不存在，无需撤销'), provenance);
          if (await reader.isReadOnly(item.libraryId)) {
            return succeeded(deniedOutcome(`文库 ${item.libraryId} 为只读，未撤销`), provenance);
          }
          const current = readFieldText(record, undoRecord.field);
          if (!sameText(current, undoRecord.nextValue)) {
            return succeeded(conflictOutcome(current, undoRecord.nextValue ?? ''), provenance);
          }
          await writer.setField(item, undoRecord.field, undoRecord.previousValue);
          if (undoRecord.recordKind && undoRecord.recordKey) {
            if (undoRecord.previousRecord) await backend.putRecord(undoRecord.previousRecord);
            else await backend.deleteRecord(undoRecord.recordKind, undoRecord.recordKey);
          }
          await backend.putUndo({ ...undoRecord, consumedAt: ctx.now() });
          await backend.appendHistory(
            itemScope(item),
            historyEntry(ctx, identity, 'undo_write', undoRecord.field, current, undoRecord.previousValue, null),
          );
          return succeeded(writtenOutcome([undoRecord.field], null), provenance);
        }

        if (undoRecord.kind === 'record') {
          if (!undoRecord.recordKind || !undoRecord.recordKey) {
            return succeeded(skippedOutcome('撤销记录不完整，无法执行'), provenance);
          }
          const current = await backend.getRecord(undoRecord.recordKind, undoRecord.recordKey);
          if (!recordContentEqual(current, undoRecord.nextRecord)) {
            return succeeded(
              {
                status: 'conflict',
                writtenFields: [],
                reason: '记录在写入后已被修改，未覆盖',
                conflictPreview: `记录键：${undoRecord.recordKey}`,
                undoToken: null,
              },
              provenance,
            );
          }
          if (undoRecord.previousRecord) await backend.putRecord(undoRecord.previousRecord);
          else await backend.deleteRecord(undoRecord.recordKind, undoRecord.recordKey);
          await backend.putUndo({ ...undoRecord, consumedAt: ctx.now() });
          await backend.appendHistory(
            recordScope(undoRecord.recordKind, undoRecord.recordKey),
            historyEntry(ctx, identity, 'undo_record', null, null, null, null),
          );
          return succeeded(writtenOutcome([], null), provenance);
        }

        if (undoRecord.kind === 'tags') {
          const snapshots = undoRecord.tagSnapshots;
          if (!snapshots.length) return succeeded(skippedOutcome('没有需要恢复的标签'), provenance);
          const live: Array<{ snapshot: TagSnapshot; record: ZoteroItemRecord }> = [];
          for (const snapshot of snapshots) {
            const record = await reader.getItem(snapshot.item);
            if (!record) continue;
            if (await reader.isReadOnly(snapshot.item.libraryId)) {
              return succeeded(deniedOutcome(`文库 ${snapshot.item.libraryId} 为只读，未撤销`), provenance);
            }
            if (!sameTagList(record.tags, snapshot.nextTags)) {
              return succeeded(
                {
                  status: 'conflict',
                  writtenFields: [],
                  reason: `条目 ${snapshot.item.libraryId}/${snapshot.item.itemKey} 的标签已被修改，未覆盖`,
                  conflictPreview: `当前标签：${record.tags.join(',')}；期望：${snapshot.nextTags.join(',')}`,
                  undoToken: null,
                },
                provenance,
              );
            }
            live.push({ snapshot, record });
          }
          for (const { snapshot } of live) {
            await writer.replaceTags(snapshot.item, snapshot.previousTags);
            await backend.appendHistory(
              itemScope(snapshot.item),
              historyEntry(ctx, identity, 'undo_tags', 'tags', snapshot.nextTags.join(','), snapshot.previousTags.join(','), null),
            );
          }
          await backend.putUndo({ ...undoRecord, consumedAt: ctx.now() });
          return succeeded(writtenOutcome(live.length ? ['tags'] : [], null), provenance);
        }

        if (undoRecord.kind === 'item') {
          const created = undoRecord.createdItem;
          if (!created) return succeeded(skippedOutcome('撤销记录不完整，无法执行'), provenance);
          if (await reader.isReadOnly(created.libraryId)) {
            return succeeded(deniedOutcome(`文库 ${created.libraryId} 为只读，未撤销`), provenance);
          }
          const record = await reader.getItem(created);
          if (!record) return succeeded(skippedOutcome('条目已不存在，无需撤销'), provenance);
          if (!fieldsMatchSnapshot(record, undoRecord.itemSnapshot)) {
            return succeeded(
              {
                status: 'conflict',
                writtenFields: [],
                reason: '条目在创建后被修改，未删除',
                conflictPreview: `条目：${created.libraryId}/${created.itemKey}`,
                undoToken: null,
              },
              provenance,
            );
          }
          await writer.deleteItem(created);
          await backend.putUndo({ ...undoRecord, consumedAt: ctx.now() });
          return succeeded(writtenOutcome([], null), provenance);
        }

        const collection = undoRecord.collection;
        const item = undoRecord.item;
        if (!collection || !item) return succeeded(skippedOutcome('撤销记录不完整，无法执行'), provenance);
        if (await reader.isReadOnly(item.libraryId)) {
          return succeeded(deniedOutcome(`文库 ${item.libraryId} 为只读，未撤销`), provenance);
        }
        const record = await reader.getItem(item);
        if (!record) return succeeded(skippedOutcome('条目已不存在，无需撤销'), provenance);
        await writer.removeFromCollection(item, collection);
        await backend.putUndo({ ...undoRecord, consumedAt: ctx.now() });
        await backend.appendHistory(
          itemScope(item),
          historyEntry(ctx, identity, 'undo_collection', 'collections', collection.collectionKey, null, null),
        );
        return succeeded(writtenOutcome([], null), provenance);
      });
    },

    async planTagRemoval(tag, ctx) {
      return run('storage', ctx, async () => {
        const target = tag.trim();
        if (!target) {
          return failed<TagRemovalPlan>(
            createProviderError({ message: '标签不能为空', provider: 'storage' }),
          );
        }
        const libraryIds = options.libraryIds ?? (await reader.libraryIds());
        const affected: Array<{ ref: ItemRef; tags: string[] }> = [];
        const collectionKeys = new Set<string>();
        for (const libraryId of libraryIds) {
          if (isAborted(ctx.signal)) return cancelled<TagRemovalPlan>();
          const records = await reader.listItemsWithTag(libraryId, target);
          for (const record of records) {
            affected.push({ ref: { ...record.ref }, tags: [...record.tags] });
            for (const collectionKey of record.collections) {
              collectionKeys.add(`${libraryId}/${collectionKey}`);
            }
          }
        }
        affected.sort(
          (left, right) => left.ref.libraryId - right.ref.libraryId || left.ref.itemKey.localeCompare(right.ref.itemKey),
        );
        if (!affected.length) return notFound<TagRemovalPlan>([], `库中没有标签 ${target}`);

        const identity = auditFor(ctx);
        const undoToken = newUndoToken();
        const undoRecord = baseUndo(undoToken, 'tags', identity, ctx.now());
        undoRecord.tag = target;
        undoRecord.field = 'tags';
        undoRecord.tagSnapshots = affected.map(({ ref, tags }) => ({
          item: { ...ref },
          previousTags: tags,
          nextTags: tags.filter((current) => current !== target),
        }));
        await backend.putUndo(undoRecord);

        const plan: TagRemovalPlan = {
          tag: target,
          scope: 'library',
          itemCount: affected.length,
          collectionCount: collectionKeys.size,
          sample: affected.slice(0, 5).map(({ ref }) => ({ ...ref })),
          includesUserTags: !target.startsWith('pe/'),
          requiresTypedConfirmation: true,
          undoToken,
        };
        return succeeded(plan, localProvenance(ctx, 'plan-tag-removal'));
      });
    },

    async removeTag(plan, typedConfirmation, ctx) {
      return run('storage', ctx, async () => {
        const provenance = localProvenance(ctx, 'remove-tag');
        if (typedConfirmation !== plan.tag) {
          return succeeded(deniedOutcome('确认文本与标签原文不一致，未执行任何修改'), provenance);
        }
        const undoRecord = await backend.getUndo(plan.undoToken);
        if (!undoRecord || undoRecord.kind !== 'tags') {
          return notFound<WriteOutcome>([], '移除计划已失效，请重新生成');
        }
        if (undoRecord.consumedAt) return succeeded(skippedOutcome('该移除计划已执行过'), provenance);
        const tag = plan.tag;
        const items = undoRecord.tagSnapshots.map((snapshot) => snapshot.item);
        const libraries = [...new Set(items.map((item) => item.libraryId))];
        for (const libraryId of libraries) {
          if (await reader.isReadOnly(libraryId)) {
            return succeeded(deniedOutcome(`文库 ${libraryId} 为只读，未移除任何标签`), provenance);
          }
        }

        const snapshots: TagSnapshot[] = [];
        for (const item of items) {
          if (isAborted(ctx.signal)) return cancelled<WriteOutcome>();
          const record = await reader.getItem(item);
          if (!record) continue;
          const tags = [...record.tags];
          if (!tags.includes(tag)) continue;
          snapshots.push({
            item: { ...item },
            previousTags: tags,
            nextTags: tags.filter((current) => current !== tag),
          });
        }
        if (!snapshots.length) return succeeded(skippedOutcome(`标签 ${tag} 已不在这些条目上`), provenance);

        const identity = auditFor(ctx);
        for (const snapshot of snapshots) {
          await writer.replaceTags(snapshot.item, snapshot.nextTags);
          await backend.appendHistory(
            itemScope(snapshot.item),
            historyEntry(
              ctx,
              identity,
              'remove_tag',
              'tags',
              snapshot.previousTags.join(','),
              snapshot.nextTags.join(','),
              plan.undoToken,
            ),
          );
        }
        const nextUndo: UndoRecord = { ...undoRecord, tagSnapshots: snapshots, item: null };
        await backend.putUndo(nextUndo);
        return succeeded(writtenOutcome(['tags'], plan.undoToken), provenance);
      });
    },

    /** 批量把条目移出收藏夹：只解除归档关系，不删除条目；支持撤销。 */
    async removeExistingItemsFromCollection(refs, target, ctx) {
      return run('storage', ctx, async () => {
        const provenance = localProvenance(ctx, 'remove-from-collection');
        const removed = [];
        const notPresent = [];
        const denied = [];
        const collections = await reader.listCollections(target.libraryId);
        if (collections.length && !collections.some((collection) => collection.collectionKey === target.collectionKey)) {
          return failed(
            createProviderError({ provider: 'storage', message: '目标收藏夹不存在' }),
          );
        }
        if (await reader.isReadOnly(target.libraryId)) {
          return succeeded(
            { status: 'denied', items: [], reason: `文库 ${target.libraryId} 为只读，未修改收藏夹`, undoToken: null },
            provenance,
          );
        }
        const identity = auditFor(ctx);
        const undoToken = newUndoToken();
        for (const ref of refs) {
          const record = await reader.getItem(ref);
          if (!record) {
            denied.push(ref);
            continue;
          }
          if (ref.libraryId !== target.libraryId) {
            denied.push(ref);
            continue;
          }
          if (!record.collections.includes(target.collectionKey)) {
            notPresent.push(ref);
            continue;
          }
          try {
            await writer.removeFromCollection(ref, target);
            removed.push(ref);
          } catch {
            denied.push(ref);
          }
        }
        if (removed.length) {
          // 逐条登记 undo：每条对应一个“把该条目加回收藏夹”的反向操作。
          for (const ref of removed) {
            const undoRecord = baseUndo(undoToken, 'collection', identity, ctx.now());
            undoRecord.item = { ...ref };
            undoRecord.collection = { ...target };
            await backend.putUndo(undoRecord);
          }
          for (const ref of removed) {
            await backend.appendHistory(
              itemScope(ref),
              historyEntry(ctx, identity, 'remove_from_collection', 'collections', target.collectionKey, null, undoToken),
            );
          }
        }
        const status = removed.length
          ? 'removed'
          : notPresent.length
            ? 'not_present'
            : denied.length
              ? 'denied'
              : 'not_present';
        return succeeded(
          {
            status,
            items: removed.length ? removed : notPresent,
            reason: denied.length && !removed.length ? '部分条目无法移出（只读或无权限）' : null,
            undoToken: removed.length ? undoToken : null,
          },
          provenance,
        );
      });
    },

    async addItemFromIdentity(identity, target, ctx, targetOptions) {
      return run('storage', ctx, async () => {
        const provenance = localProvenance(ctx, 'add-item');
        const strongFields = strongIdentifierFields(identity);
        if (!strongFields.length) {
          return succeeded(
            deniedAdd('缺少强标识（DOI/PMID/arXiv/OpenAlex/语义学者），仅题名匹配不得自动入库'),
            provenance,
          );
        }
        const libraryId = await resolveTargetLibrary(target?.libraryId ?? targetOptions?.libraryId ?? null);
        if (libraryId === null) {
          return failed<ItemAddOutcome>(
            createProviderError({ message: '没有可写入的文库', provider: 'storage' }),
          );
        }
        if (await reader.isReadOnly(libraryId)) {
          return succeeded(deniedAdd(`文库 ${libraryId} 为只读，未新建条目`), provenance);
        }
        if (target && target.libraryId !== libraryId) {
          return succeeded(deniedAdd('目标收藏夹与条目不在同一文库'), provenance);
        }
        if (target) {
          const collections = await reader.listCollections(libraryId);
          if (collections.length && !collections.some((collection) => collection.collectionKey === target.collectionKey)) {
            return succeeded<ItemAddOutcome>(
              { status: 'failed', item: null, reason: '目标收藏夹不存在', undoToken: null },
              provenance,
            );
          }
        }

        const query: IdentifierQuery = {
          doi: normalizeDoi(identity.doi),
          pmid: normalizePmid(identity.pmid),
          arxivId: normalizeArxivId(identity.arxivId),
          openAlexId: normalizeOpenAlexId(identity.openAlexId),
          semanticScholarId: normalizeSemanticScholarId(identity.semanticScholarId),
        };
        const existingRecords = await reader.findByIdentifiers(libraryId, query);
        let best: { record: ZoteroItemRecord; confidence: number } | null = null;
        for (const record of existingRecords) {
          const built = buildWorkIdentity(record, aliasTable);
          const comparison = compareIdentity(identity, built.identity);
          if (comparison.conflicts.length || comparison.confidence <= 0) continue;
          if (!best || comparison.confidence > best.confidence) {
            best = { record, confidence: comparison.confidence };
          }
        }

        if (best) {
          if (best.confidence < AUTO_WRITE_CONFIDENCE) {
            return succeeded(
              deniedAdd(
                `同库存在相似条目但置信度 ${best.confidence.toFixed(2)} 低于 ${AUTO_WRITE_CONFIDENCE}，需人工复核`,
              ),
              provenance,
            );
          }
          const auditIdentity = auditFor(ctx);
          if (target && !best.record.collections.includes(target.collectionKey)) {
            const undoToken = newUndoToken();
            await writer.addToCollection(best.record.ref, target);
            const undoRecord = baseUndo(undoToken, 'collection', auditIdentity, ctx.now());
            undoRecord.item = { ...best.record.ref };
            undoRecord.collection = { ...target };
            await backend.putUndo(undoRecord);
            await backend.appendHistory(
              itemScope(best.record.ref),
              historyEntry(ctx, auditIdentity, 'add_to_collection', 'collections', null, target.collectionKey, undoToken),
            );
            return succeeded<ItemAddOutcome>(
              {
                status: 'linked_existing',
                item: best.record.ref,
                reason: '已存在同标识条目，已加入目标收藏夹',
                undoToken,
              },
              provenance,
            );
          }
          return succeeded<ItemAddOutcome>(
            {
              status: 'already_present',
              item: best.record.ref,
              reason: '条目已存在且已在目标收藏夹',
              undoToken: null,
            },
            provenance,
          );
        }

        const auditIdentity = auditFor(ctx);
        const fields = buildNewItemFields(identity);
        const created = await writer.createItem({
          libraryId,
          itemType: 'journalArticle',
          fields,
          creators: creatorsFromAuthors(identity.authors),
        });
        if (target) {
          try {
            await writer.addToCollection(created, target);
          } catch (error) {
            // 收藏夹写入失败时回滚刚建的条目，避免留下半成品。
            try {
              await writer.deleteItem(created);
            } catch {
              // 回滚失败交由上层错误处理；不掩盖原始错误
            }
            throw error;
          }
        }
        const undoToken = newUndoToken();
        const undoRecord = baseUndo(undoToken, 'item', auditIdentity, ctx.now());
        undoRecord.createdItem = { ...created };
        undoRecord.item = { ...created };
        undoRecord.itemSnapshot = fields;
        await backend.putUndo(undoRecord);
        await backend.appendHistory(
          itemScope(created),
          historyEntry(ctx, auditIdentity, 'create_item', null, null, identity.title ?? identity.doi, undoToken),
        );
        return succeeded<ItemAddOutcome>({ status: 'created', item: created, reason: null, undoToken }, provenance);
      });
    },

    async addExistingItemToCollection(ref, target, ctx) {
      return run('storage', ctx, async () => {
        const provenance = localProvenance(ctx, 'add-to-collection');
        const record = await reader.getItem(ref);
        if (!record) return notFound<ItemAddOutcome>([], '条目不在库中');
        if (target.libraryId !== ref.libraryId) {
          return succeeded(deniedAdd('收藏夹与条目不在同一文库'), provenance);
        }
        if (await reader.isReadOnly(ref.libraryId)) {
          return succeeded(deniedAdd(`文库 ${ref.libraryId} 为只读，未加入收藏夹`), provenance);
        }
        const collections = await reader.listCollections(ref.libraryId);
        if (collections.length && !collections.some((collection) => collection.collectionKey === target.collectionKey)) {
          return succeeded<ItemAddOutcome>(
            { status: 'failed', item: ref, reason: '目标收藏夹不存在', undoToken: null },
            provenance,
          );
        }
        if (record.collections.includes(target.collectionKey)) {
          return succeeded<ItemAddOutcome>({ status: 'already_present', item: ref, reason: null, undoToken: null }, provenance);
        }
        const identity = auditFor(ctx);
        const undoToken = newUndoToken();
        await writer.addToCollection(ref, target);
        const undoRecord = baseUndo(undoToken, 'collection', identity, ctx.now());
        undoRecord.item = { ...ref };
        undoRecord.collection = { ...target };
        await backend.putUndo(undoRecord);
        await backend.appendHistory(
          itemScope(ref),
          historyEntry(ctx, identity, 'add_to_collection', 'collections', null, target.collectionKey, undoToken),
        );
        return succeeded<ItemAddOutcome>({ status: 'linked_existing', item: ref, reason: null, undoToken }, provenance);
      });
    },

    async exportJson(ctx) {
      return run('storage', ctx, async () => {
        const records: StorageExportRecord[] = (await backend.listRecords(undefined,{compactCitations:true})).map((record) => ({
          kind: record.kind,
          key: record.key,
          payload: record.payload,
        }));
        for (const scope of await backend.listHistoryScopes()) {
          records.push({ kind: 'history', key: scope, payload: await backend.listHistory(scope) });
        }
        const payload: StorageExport = {
          schemaVersion: STORAGE_SCHEMA_VERSION,
          exportedAt: ctx.now(),
          records,
        };
        return succeeded(payload, localProvenance(ctx, 'export-json'));
      });
    },

    async importJson(payload, ctx) {
      return run('storage', ctx, async () => {
        const provenance = localProvenance(ctx, 'import-json');
        if (
          !payload ||
          typeof payload !== 'object' ||
          typeof payload.schemaVersion !== 'string' ||
          !Array.isArray(payload.records)
        ) {
          return failed<MigrationReport>(
            createProviderError({
              message: '导入数据格式无效：需要 schemaVersion 与 records 数组',
              provider: 'storage',
            }),
          );
        }
        const applied: string[] = [];
        const skipped: string[] = [];
        for (const record of payload.records) {
          if (!record || typeof record !== 'object') {
            skipped.push('无效记录（不是对象）');
            continue;
          }
          const kind = (record as { kind?: unknown }).kind;
          const key = (record as { key?: unknown }).key;
          if (typeof kind !== 'string' || !(STORAGE_RECORD_KINDS as readonly string[]).includes(kind)) {
            skipped.push(`未知记录类型：${String(kind)}`);
            continue;
          }
          if (typeof key !== 'string' || !key.trim()) {
            skipped.push(`记录缺少键：${kind}`);
            continue;
          }
          if (kind === 'history') {
            skipped.push(`history:${key}（append-only 审计，不导入）`);
            continue;
          }
          const recordKind = kind as StorageRecordKind;
          const upgrade = upgradeRecordPayload(
            recordKind,
            (record as { payload?: unknown }).payload,
            payload.schemaVersion,
          );
          await backend.putRecord({
            kind: recordKind,
            key,
            schemaVersion: RECORD_SCHEMA_VERSION,
            payload: upgrade.payload,
            updatedAt: ctx.now(),
          });
          applied.push(`${recordKind}:${key}`);
        }
        return succeeded<MigrationReport>(
          {
            fromVersion: payload.schemaVersion,
            toVersion: STORAGE_SCHEMA_VERSION,
            applied,
            skipped,
          },
          provenance,
        );
      });
    },

    async migrate(ctx) {
      return run('storage', ctx, async () => {
        const provenance = localProvenance(ctx, 'migrate');
        const storedVersion = await backend.getSchemaVersion();
        const fromVersion = storedVersion ?? STORAGE_SCHEMA_VERSION;
        const applied: string[] = [];
        const skipped: string[] = [];
        if (compareVersions(fromVersion, STORAGE_SCHEMA_VERSION) >= 0) {
          if (storedVersion === null) await backend.setSchemaVersion(STORAGE_SCHEMA_VERSION);
          skipped.push('已是最新版本');
          return succeeded<MigrationReport>(
            { fromVersion: STORAGE_SCHEMA_VERSION, toVersion: STORAGE_SCHEMA_VERSION, applied, skipped },
            provenance,
          );
        }
        let running = fromVersion;
        for (const migration of createStorageMigrations()) {
          if (compareVersions(running, STORAGE_SCHEMA_VERSION) >= 0) break;
          if (migration.fromVersion !== running) continue;
          await migration.apply(backend);
          applied.push(migration.id);
          running = migration.toVersion;
        }
        if (compareVersions(running, STORAGE_SCHEMA_VERSION) < 0) {
          skipped.push(`缺少从 ${running} 到 ${STORAGE_SCHEMA_VERSION} 的迁移`);
        }
        await backend.setSchemaVersion(running);
        return succeeded<MigrationReport>({ fromVersion, toVersion: running, applied, skipped }, provenance);
      });
    },
  };

  const affiliationStore: AffiliationStore = {
    async readAffiliation(ref, ctx) {
      return run('storage', ctx, async () => {
        const key = itemRefKey(ref);
        if (!key || !(await reader.getItem(ref))) return notFound<WorkAffiliation | null>([], '条目不在库中');
        const stored = await backend.getRecord('affiliation', key);
        if (!stored) return succeeded(null, localProvenance(ctx, 'read-affiliation'));
        const value = (stored.payload as StoredAffiliation).affiliation;
        assertAffiliation(value);
        return succeeded(value, localProvenance(ctx, 'read-affiliation'));
      });
    },
    async writeAffiliation(ref, affiliation, ctx) {
      return run('storage', ctx, async () => {
        const provenance = localProvenance(ctx, 'write-affiliation');
        const key = itemRefKey(ref);
        if (!key || !(await reader.getItem(ref))) return notFound<WriteOutcome>([], '条目不在库中');
        if (await reader.isReadOnly(ref.libraryId)) return succeeded(deniedOutcome('文库为只读，未保存机构'), provenance);
        assertAffiliation(affiliation);
        const previous = await backend.getRecord('affiliation', key);
        const current = previous ? (previous.payload as StoredAffiliation).affiliation : null;
        if (current) assertAffiliation(current);
        if (current?.manualEdited && !affiliation.manualEdited) return succeeded(skippedOutcome('保留用户手动编辑的机构与国家'), provenance);
        let next = affiliation;
        if (current && !affiliation.manualEdited) {
          const institutions = current.institutions.map(value => ({ ...value }));
          const known = (value: string | null) => Boolean(value?.trim() && !/^(?:无|未知|unknown|n\/a|[-—–]+)$/i.test(value.trim()));
          for (const value of affiliation.institutions) {
            const index = institutions.findIndex(old => old.institutionName.trim().toLowerCase() === value.institutionName.trim().toLowerCase());
            if (index < 0) institutions.push(value);
            else {
              const old = institutions[index]!;
              institutions[index] = { ...value, ...old, countryCode: known(old.countryCode) ? old.countryCode : value.countryCode, countryName: known(old.countryName) ? old.countryName : value.countryName, rorId: old.rorId ?? value.rorId };
            }
          }
          next = { ...affiliation, institutions, countries: [...new Set([...current.countries, ...(affiliation.institutions.length ? [] : affiliation.countries), ...institutions.flatMap(record => known(record.countryCode) ? [record.countryCode!] : known(record.countryName) ? [record.countryName!] : [])])], evidence: [...current.evidence, ...affiliation.evidence] };
        }
        if (JSON.stringify(current) === JSON.stringify(next) || (current && JSON.stringify([current.institutions,current.countries]) === JSON.stringify([next.institutions,next.countries]))) return succeeded(skippedOutcome('机构与国家内容相同'), provenance);
        if (ctx.signal.aborted) return cancelled();
        const undoToken = await persistRecord({ kind: 'affiliation', key, payload: { item: ref, affiliation: next, schemaVersion: RECORD_SCHEMA_VERSION } satisfies StoredAffiliation, ctx, identity: auditFor(ctx), action: 'write_affiliation', field: 'affiliation' });
        return succeeded(writtenOutcome(['affiliation'], undoToken), provenance);
      });
    },
  };

  const extraStore: ExtraFieldStore = {
    async readExtra(ref, ctx) {
      return run('storage', ctx, async () => {
        const record = await reader.getItem(ref);
        if (!record) return notFound<string>([], '条目不在库中');
        return succeeded(record.fields.extra ?? '', localProvenance(ctx, 'read-extra'));
      });
    },

    async writeExtraLine(ref, key, value, mode, ctx) {
      return run('storage', ctx, async () => {
        const provenance = localProvenance(ctx, 'write-extra');
        const lineKey = key.trim();
        const lineValue = value.trim();
        if (!EXTRA_KEY_PATTERN.test(lineKey)) {
          return failed<WriteOutcome>(
            createProviderError({ message: `extra 键名不合法：${lineKey}`, provider: 'storage' }),
          );
        }
        if (!lineValue) {
          return failed<WriteOutcome>(
            createProviderError({ message: 'extra 行内容不能为空', provider: 'storage' }),
          );
        }
        if (/[\r\n]/.test(value)) {
          return failed<WriteOutcome>(
            createProviderError({ message: 'extra 行内容不能包含换行', provider: 'storage' }),
          );
        }
        const record = await reader.getItem(ref);
        if (!record) return notFound<WriteOutcome>([], '条目不在库中');
        if (await reader.isReadOnly(ref.libraryId)) {
          return succeeded(deniedOutcome(`文库 ${ref.libraryId} 为只读，未写入 extra`), provenance);
        }

        const currentText = record.fields.extra ?? null;
        const lines = splitExtraLines(currentText);
        const index = findExtraLineIndex(lines, lineKey);
        const nextLine = `${lineKey}: ${lineValue}`;
        let nextLines: string[];
        if (index >= 0) {
          const existingLine = lines[index] ?? '';
          if (mode === 'fill' && (extraLineValue(existingLine) ?? '')) {
            return succeeded(skippedOutcome(`extra 已有 ${lineKey}，fill 模式保留原值`), provenance);
          }
          if (existingLine.trim() === nextLine) {
            return succeeded(skippedOutcome('extra 行内容相同，无需写入'), provenance);
          }
          nextLines = [...lines];
          nextLines[index] = nextLine;
        } else {
          nextLines = [...lines];
          let insertAt = nextLines.length;
          while (insertAt > 0 && (nextLines[insertAt - 1] ?? '').trim() === '') insertAt -= 1;
          nextLines.splice(insertAt, 0, nextLine);
        }

        const nextText = nextLines.join('\n');
        const identity = auditFor(ctx);
        const undoToken = newUndoToken();
        await writer.setField(ref, 'extra', nextText);
        const undoRecord = baseUndo(undoToken, 'field', identity, ctx.now());
        undoRecord.item = { ...ref };
        undoRecord.field = 'extra';
        undoRecord.previousValue = currentText;
        undoRecord.nextValue = nextText;
        await backend.putUndo(undoRecord);
        await backend.appendHistory(
          itemScope(ref),
          historyEntry(ctx, identity, 'write_extra', 'extra', currentText, nextText, undoToken),
        );
        return succeeded(writtenOutcome(['extra'], undoToken), provenance);
      });
    },
  };

  /**
   * 内部状态标记（v1.7.0）：迁移台账等“某个状态点是否发生过”。
   *
   * 载荷固定为空对象：云同步只做字段白名单清洗，时间放在记录自身的
   * `updatedAt`，多端合并时不会产生载荷冲突或冲突归档。
   */
  const stateStore: StateMarkerStore = {
    async readMarker(key, ctx) {
      return run('storage', ctx, async () => {
        if (!key.trim()) return notFound<StateMarker>([], '状态标记 key 不能为空');
        const record = await backend.getRecord('state', key);
        if (!record) return notFound<StateMarker>([], '没有该状态标记');
        return succeeded<StateMarker>(
          { key: record.key, updatedAt: record.updatedAt },
          localProvenance(ctx, 'plugin-state'),
        );
      });
    },
    async writeMarker(key, ctx) {
      return run('storage', ctx, async () => {
        const normalized = key.trim();
        const provenance = localProvenance(ctx, 'plugin-state');
        if (!normalized) return succeeded(deniedOutcome('状态标记 key 不能为空'), provenance);
        await backend.putRecord({
          kind: 'state',
          key: normalized,
          schemaVersion: RECORD_SCHEMA_VERSION,
          payload: {},
          updatedAt: ctx.now(),
        });
        return succeeded(writtenOutcome([], null), provenance);
      });
    },
    async removeMarker(key, ctx) {
      return run('storage', ctx, async () => {
        const provenance = localProvenance(ctx, 'plugin-state');
        const removed = await backend.deleteRecord('state', key);
        return succeeded(removed ? writtenOutcome([], null) : skippedOutcome('状态标记不存在'), provenance);
      });
    },
    async listMarkers(ctx) {
      return run('storage', ctx, async () => {
        const records = await backend.listRecords('state');
        return succeeded<StateMarker[]>(
          records.map((record) => ({ key: record.key, updatedAt: record.updatedAt })),
          localProvenance(ctx, 'plugin-state'),
        );
      });
    },
  };

  service.extra = extraStore;
  service.affiliations = affiliationStore;
  service.state = stateStore;

  return service;
}

export function createIdentityService(options: IdentityServiceOptions): IdentityService {
  const { reader } = options;
  const aliasTable = options.aliasTable;

  return {
    async resolve(ref, ctx) {
      if (isAborted(ctx.signal)) return cancelled<WorkIdentity>();
      try {
        const record = await reader.getItem(ref);
        if (!record) return notFound<WorkIdentity>([], '条目不在库中');
        const built = buildWorkIdentity(record, aliasTable);
        const provenance = localProvenance(ctx, 'zotero-item');
        if (built.conflicts.length) {
          return partial(built.identity, provenance, `标识冲突，需人工复核：${built.conflicts.join('；')}`);
        }
        return succeeded(built.identity, provenance);
      } catch (error) {
        if (error instanceof TaskCancelledError) return cancelled<WorkIdentity>();
        return failed<WorkIdentity>(failureFrom(error, 'identity'));
      }
    },

    async resolveJournal(ref, ctx) {
      if (isAborted(ctx.signal)) return cancelled<JournalIdentity>();
      try {
        const record = await reader.getItem(ref);
        if (!record) return notFound<JournalIdentity>([], '条目不在库中');
        const journal = buildJournalIdentity(record, aliasTable);
        const provenance = localProvenance(ctx, 'zotero-item');
        if (!journal.issn && !journal.issnL) {
          if (!journal.title && journal.aliases.length === 0) {
            return notFound<JournalIdentity>([], '条目没有期刊信息');
          }
          return partial(journal, provenance, '缺少 ISSN/ISSN-L，仅按刊名识别，需人工确认');
        }
        return succeeded(journal, provenance);
      } catch (error) {
        if (error instanceof TaskCancelledError) return cancelled<JournalIdentity>();
        return failed<JournalIdentity>(failureFrom(error, 'identity'));
      }
    },
  };
}

export function createStorageServices(options: StorageServiceOptions): StorageServices {
  return {
    storage: createStorageService(options),
    identity: createIdentityService({ reader: options.reader, aliasTable: options.aliasTable }),
  };
}
