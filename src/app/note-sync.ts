import type { RuntimeItem, RuntimeZotero } from './runtime.js';
import type { StorageBackend, StoredRecordEnvelope } from '../modules/storage/index.js';
import {
  buildNoteData, createNoteMirror, NOTE_TITLE, type NoteData, type NoteMirror, type NoteRecord,
} from './adapters/zotero-note-mirror.js';
import { planRestore, type MirroredRecord } from './note-restore.js';

/** 参与笔记同步的记录类型（与计划一致：条目的全部记录）。 */
export const NOTE_RECORD_KINDS = ['affiliation', 'ai_note', 'keyword_index', 'abstract', 'citations', 'metrics'] as const;

export interface NotePushStats { notes: number; written: number; skipped: number; records: number; orphans: number }
export interface NotePullStats { notes: number; applied: number; kept: number; conflicts: string[]; protectedKeys: string[] }

export interface NoteSync {
  enabled(): boolean;
  /** 本机记录 → 笔记（每个条目一条 + 一条库级）。 */
  push(): Promise<NotePushStats>;
  /** 笔记 → 本机记录（按 updatedAt 合并，保护人工编辑）。 */
  pull(): Promise<NotePullStats>;
  /** 记录写入后调用：合并成一次延后写入，避免每条记录都 save 一次。 */
  schedule(delayMs?: number): void;
  /** 删除本库全部镜像笔记，返回删除条数。 */
  cleanup(): Promise<number>;
  mirror(): NoteMirror;
}

function normalizeDoi(value: string | null | undefined): string | null {
  const clean = (value ?? '').trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '');
  return /^10\.\d{4,9}\/\S+$/.test(clean) ? clean : null;
}

function normalizeIssn(value: string | null | undefined): string[] {
  const out: string[] = [];
  const clean = (value ?? '').toUpperCase();
  for (const match of clean.match(/\d{4}-?\d{3}[\dX]/g) ?? []) out.push(`${match.slice(0, 4)}-${match.slice(-4)}`);
  return out;
}

interface HostIndex {
  byItem: Map<string, RuntimeItem>;
  byDoi: Map<string, RuntimeItem[]>;
  byJournal: Map<string, RuntimeItem[]>;
}

export function createNoteSync(options: {
  zotero: RuntimeZotero;
  backend: StorageBackend;
  enabled: () => boolean;
  now?: () => string;
}): NoteSync {
  const mirror = createNoteMirror(options.zotero);
  const now = options.now ?? (() => new Date().toISOString());
  let timer: ReturnType<typeof setTimeout> | null = null;

  const libraries = (): number[] => {
    const all = options.zotero.Libraries?.getAll?.() ?? [];
    const ids = all.map(entry => entry.libraryID).filter(id => Number.isInteger(id));
    return ids.length ? [...new Set(ids)] : [options.zotero.Libraries?.userLibraryID ?? 1];
  };

  const indexOf = async (libraryId: number): Promise<HostIndex> => {
    const index: HostIndex = { byItem: new Map(), byDoi: new Map(), byJournal: new Map() };
    const ids = (await options.zotero.Items?.getAll?.(libraryId, true, false, true)) ?? [];
    for (const id of ids) {
      const item = options.zotero.Items?.get(id);
      if (!item || item.deleted) continue;
      index.byItem.set(`${item.libraryID}/${item.key}`, item);
      const doi = normalizeDoi(item.getField('DOI'));
      if (doi) index.byDoi.set(doi, [...(index.byDoi.get(doi) ?? []), item]);
      const journals = [...normalizeIssn(item.getField('ISSN')), item.getField('publicationTitle')?.trim().toLowerCase()].filter((value): value is string => Boolean(value));
      for (const journal of journals) index.byJournal.set(journal, [...(index.byJournal.get(journal) ?? []), item]);
    }
    return index;
  };

  const readRecords = async (): Promise<StoredRecordEnvelope[]> => {
    const out: StoredRecordEnvelope[] = [];
    for (const kind of NOTE_RECORD_KINDS) {
      const records = await options.backend.listRecords(kind, { compactCitations: true });
      out.push(...records);
    }
    return out;
  };

  return {
    enabled: options.enabled,
    mirror: () => mirror,

    async push() {
      const records = await readRecords();
      const stats: NotePushStats = { notes: 0, written: 0, skipped: 0, records: records.length, orphans: 0 };
      const libraryId = options.zotero.Libraries?.userLibraryID ?? 1;
      const index = await indexOf(libraryId);
      const perItem = new Map<RuntimeItem, MirroredRecord[]>();
      const orphans: StoredRecordEnvelope[] = [];

      for (const record of records) {
        const entry: MirroredRecord = {
          kind: record.kind, key: record.key,
          schemaVersion: record.schemaVersion ?? '1.0.0',
          updatedAt: record.updatedAt ?? now(),
          payload: record.payload as Record<string, unknown>,
        };
        const hosts = hostsOf(entry, index);
        if (!hosts.length) { orphans.push(record); continue; }
        for (const host of hosts) perItem.set(host, [...(perItem.get(host) ?? []), entry]);
      }

      for (const [item, entries] of perItem) {
        const data = buildNoteData({
          host: { kind: 'item', libraryId: item.libraryID, itemKey: item.key },
          records: entries, writtenAt: now(),
        });
        const result = await mirror.write(item, data, { writtenAt: now() });
        stats.notes += 1;
        if (result.written) stats.written += 1; else stats.skipped += 1;
      }

      if (orphans.length) {
        stats.orphans = orphans.length;
        const data = buildNoteData({
          host: { kind: 'library', libraryId },
          records: orphans.map(record => ({
            kind: record.kind, key: record.key,
            schemaVersion: record.schemaVersion ?? '1.0.0',
            updatedAt: record.updatedAt ?? now(),
            payload: record.payload as Record<string, unknown>,
          })),
          writtenAt: now(),
        });
        const result = await mirror.writeLibrary(libraryId, data, { writtenAt: now() });
        stats.notes += 1;
        if (result.written) stats.written += 1; else stats.skipped += 1;
      }

      return stats;
    },

    async pull() {
      const libraryId = options.zotero.Libraries?.userLibraryID ?? 1;
      const notes = await mirror.scan(libraryId);
      const local = await readRecords();
      const plan = planRestore(notes, local.map(record => ({
        kind: record.kind, key: record.key,
        schemaVersion: record.schemaVersion ?? '1.0.0',
        updatedAt: record.updatedAt ?? '',
        payload: record.payload as Record<string, unknown>,
      } satisfies MirroredRecord)));
      for (const write of plan.writes) {
        await options.backend.putRecord({
          kind: write.kind as StoredRecordEnvelope['kind'],
          key: write.key,
          schemaVersion: write.schemaVersion,
          updatedAt: write.updatedAt,
          payload: write.payload,
        } as StoredRecordEnvelope);
      }
      return { notes: notes.length, applied: plan.writes.length, kept: plan.kept.length, conflicts: plan.conflicts, protectedKeys: plan.protectedKeys };
    },

    schedule(delayMs = 2000) {
      if (!options.enabled()) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void this.push().catch(() => undefined);
      }, delayMs);
      (timer as { unref?: () => void }).unref?.();
    },

    async cleanup() {
      let removed = 0;
      for (const libraryId of libraries()) {
        const notes = await mirror.scan(libraryId);
        for (const data of notes) {
          if (data.host.kind === 'library') {
            const found = await mirror.readLibrary(libraryId);
            if (found) { await options.zotero.Items?.trashTx?.(found.note.id); removed += 1; }
            continue;
          }
          if (!data.host.itemKey) continue;
          const item = await options.zotero.Items?.getByLibraryAndKeyAsync(data.host.libraryId, data.host.itemKey);
          if (item) removed += await mirror.remove(item);
        }
      }
      return removed;
    },
  };

  function hostsOf(record: MirroredRecord, index: HostIndex): RuntimeItem[] {
    if (record.kind === 'citations') {
      const doi = normalizeDoi(record.key.split('|')[0]!.replace(/^doi:/, ''));
      return doi ? index.byDoi.get(doi) ?? [] : [];
    }
    if (record.kind === 'metrics') {
      const byIssn = index.byJournal.get(record.key) ?? [];
      if (byIssn.length) return byIssn;
      const title = record.key.trim().toLowerCase();
      return index.byJournal.get(title) ?? [];
    }
    const item = index.byItem.get(record.key);
    return item ? [item] : [];
  }
}

export type { NoteData, NoteRecord };
export { NOTE_TITLE };
