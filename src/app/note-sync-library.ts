import type { RuntimeZotero } from './runtime.js';
import type { StorageBackend } from '../modules/storage/index.js';
import type { NoteMirror } from './adapters/zotero-note-mirror.js';
import { buildNoteData } from './adapters/zotero-note-mirror.js';
import type { NoteSettingsSync } from './note-sync-settings.js';
import type { NotePushStats } from './note-sync-types.js';

/**
 * 库级笔记写入。
 *
 * 从 note-sync.ts 抽出（2026-12-02）：库级「期刊信息 / 设置」的写入与
 * 条目笔记的增量推送是两条不同的写路径，分开后 note-sync.ts 只负责编排。
 *
 * 结构（0.3.167 起）：一个固定标题的容器条目，其下两条子笔记——
 * 设置快照与分页的期刊信息；孤儿记录（条目已删/作品从不在库）也放这里。
 */
export interface NoteLibraryWriterDeps {
  zotero: RuntimeZotero;
  mirror: NoteMirror;
  backend: StorageBackend;
  settings: NoteSettingsSync;
  now: () => string;
}

export interface NoteLibraryRecord {
  kind: string;
  key: string;
  schemaVersion: string;
  updatedAt: string;
  payload: Record<string, unknown>;
}

export interface NoteLibraryWriter {
  pushLibrary(libraryId: number, orphanRecords: NoteLibraryRecord[]): Promise<{ written: boolean; noteId: number | null } | null>;
  pushJournalPages(): Promise<NotePushStats>;
  pushSettings(): Promise<{ written: boolean; conflicts: string[] }>;
}

export function createNoteLibraryWriter(deps: NoteLibraryWriterDeps): NoteLibraryWriter {
  const { zotero, mirror, backend, settings } = deps;
  const now = deps.now;
  const libraryId = (): number => zotero.Libraries?.userLibraryID ?? 1;

  const writer: NoteLibraryWriter = {
    /** 库级笔记：孤儿记录 + 设置/界面偏好/词库。 */
    async pushLibrary(libraryIdToWrite, orphanRecords) {
      const snapshot = await settings.snapshot();
      if (!orphanRecords.length && !snapshot) return null;
      const data = buildNoteData({
        host: { kind: 'library', libraryId: libraryIdToWrite },
        records: orphanRecords,
        writtenAt: now(),
      });
      const result = await mirror.writeLibrary(libraryIdToWrite, data, {
        writtenAt: now(),
        ...(snapshot ? { settings: snapshot.merged } : {}),
      });
      if (snapshot) await settings.saveBase(snapshot.merged);
      return { written: result.written, noteId: result.noteId };
    },

    /** 只重写库级「期刊信息」分页笔记（指标记录变化时用）。 */
    async pushJournalPages() {
      const journalRecords = await backend.listRecords('metrics', {});
      const library = await writer.pushLibrary(libraryId(), journalRecords.map((record) => ({
        kind: record.kind,
        key: record.key,
        schemaVersion: record.schemaVersion ?? '1.0.0',
        updatedAt: record.updatedAt ?? now(),
        payload: record.payload as Record<string, unknown>,
      })));
      return {
        notes: library ? 1 : 0,
        written: library?.written ? 1 : 0,
        skipped: library && !library.written ? 1 : 0,
        records: journalRecords.length,
        orphans: journalRecords.length,
        skippedOrphans: 0,
      };
    },

    /** 只推送设置（模块设置/界面偏好/词库）到库级笔记。 */
    async pushSettings() {
      const snapshot = await settings.snapshot();
      if (!snapshot) return { written: false, conflicts: [] };
      const result = await mirror.writeLibrary(libraryId(), buildNoteData({
        host: { kind: 'library', libraryId: libraryId() },
        records: [],
        writtenAt: now(),
      }), {
        writtenAt: now(),
        settings: snapshot.merged,
      });
      await settings.saveBase(snapshot.merged);
      return { written: result.written, conflicts: snapshot.conflicts };
    },
  };

  return writer;
}
