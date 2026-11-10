import { flattenNoteData, isSharedRecord, type NoteData, type NoteRecord } from './adapters/zotero-note-mirror.js';

/** 还原/合并时认的最小记录形状，与 `StoredRecordEnvelope` 兼容。 */
export interface MirroredRecord {
  kind: string;
  key: string;
  schemaVersion: string;
  updatedAt: string;
  payload: Record<string, unknown>;
}

export interface RestorePlan {
  /** 需要写入本机的记录（笔记里的更新版本）。 */
  writes: MirroredRecord[];
  /** 本机更新或同时间不同内容而保留下来的记录键。 */
  kept: string[];
  /** 同 `updatedAt` 但内容不同：保留本机并要求人工确认。 */
  conflicts: string[];
  /** 用户手改过的机构记录被笔记里的自动结果覆盖时的跳过清单。 */
  protectedKeys: string[];
}

const recordId = (kind: string, key: string): string => `${kind}\u0000${key}`;

function timeOf(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function manualEdited(payload: Record<string, unknown>): boolean {
  const affiliation = payload.affiliation as { manualEdited?: unknown } | undefined;
  return Boolean(affiliation && affiliation.manualEdited === true);
}

/**
 * 把笔记里的记录与本机记录合并成一份"要写什么"的清单。
 *
 * 规则（与计划的冲突策略一致）：
 * - 同一个 `(kind, key)` 取 `updatedAt` 更新的一方；
 * - `updatedAt` 相同但内容不同 → 保留本机并记冲突，不静默覆盖；
 * - 本机机构记录 `manualEdited = true` 时，笔记里的非人工结果永不覆盖它（跨机器手改优先）。
 *
 * 纯函数，不碰 Zotero 与磁盘，便于直接测试。
 */
export function planRestore(notes: readonly NoteData[], local: readonly MirroredRecord[]): RestorePlan {
  const incoming = new Map<string, { record: MirroredRecord; host: string }>();
  for (const note of notes) {
    for (const entry of flattenNoteData(note)) {
      const record: MirroredRecord = { kind: entry.kind, key: entry.key, ...entry.record };
      const id = recordId(entry.kind, entry.key);
      const previous = incoming.get(id);
      if (!previous || timeOf(record.updatedAt) > timeOf(previous.record.updatedAt)) {
        incoming.set(id, { record, host: note.host.kind });
      }
    }
  }

  const plan: RestorePlan = { writes: [], kept: [], conflicts: [], protectedKeys: [] };
  const localById = new Map(local.map(record => [recordId(record.kind, record.key), record]));

  for (const [id, entry] of incoming) {
    const current = localById.get(id);
    if (!current) { plan.writes.push(entry.record); continue; }
    const incomingStructural = JSON.stringify(entry.record.payload) !== JSON.stringify(current.payload);
    if (!incomingStructural) { plan.kept.push(id); continue; }
    const incomingTime = timeOf(entry.record.updatedAt);
    const localTime = timeOf(current.updatedAt);
    if (incomingTime < localTime) { plan.kept.push(id); continue; }
    if (incomingTime === localTime) { plan.conflicts.push(id); continue; }
    // 笔记更新：除非本机是人工编辑过的机构数据。
    if (entry.record.kind === 'affiliation' && manualEdited(current.payload) && !manualEdited(entry.record.payload)) {
      plan.protectedKeys.push(id);
      continue;
    }
    plan.writes.push(entry.record);
  }

  return plan;
}

/** 记录是否属于"按条目存放"的单值类型。 */
export function isItemScopedKind(kind: string): boolean {
  return !isSharedRecord(kind);
}

export type { NoteData, NoteRecord };
