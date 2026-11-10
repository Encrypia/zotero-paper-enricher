import type { HeaderSelectionStore } from '../../ui/header-selection.js';
import { SCAN_COLUMNS, columnEnabled, createFieldSelection, type FieldSelection } from '../../ui/types.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from './prefs.js';
export const SCAN_HEADER_KEY = 'ui.scanHeaderSelection';
export const AI_HEADER_KEY = 'ui.aiHeaderSelection';
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const boolean = (value: unknown, fallback: boolean): boolean => typeof value === 'boolean' ? value : fallback;
export function createHeaderSelectionStore(prefs: PrefAccess): HeaderSelectionStore {
  return {
    readScan() {
      const saved = object(readJsonPref<unknown>(prefs, SCAN_HEADER_KEY, null));
      const columns = Object.fromEntries(SCAN_COLUMNS.map(def => [def.key, boolean(saved[def.key], def.key!=='referenceOrder')]));
      const groups = Object.fromEntries(['abstract', 'keywords', 'fulltext', 'citations', 'affiliation', 'metrics'].map(group => [group, SCAN_COLUMNS.some(def => def.group === group && columns[def.key])]));
      return createFieldSelection({ ...groups, columns });
    },
    writeScan(fields: FieldSelection) {
      writeJsonPref(prefs, SCAN_HEADER_KEY, Object.fromEntries(SCAN_COLUMNS.map(def => [def.key, columnEnabled(fields, def.key)])));
    },
    readAi() {
      const saved = object(readJsonPref<unknown>(prefs, AI_HEADER_KEY, null));
      return {
        note: boolean(saved.note, true),
        keywords: boolean(saved.keywords, true),
        useFulltext: boolean(saved.useFulltext, false),
        autoAcceptTerms: boolean(saved.autoAcceptTerms, false),
      };
    },
    writeAi(selection) {
      writeJsonPref(prefs, AI_HEADER_KEY, {
        note: selection.note,
        keywords: selection.keywords,
        useFulltext: selection.useFulltext,
        autoAcceptTerms: selection.autoAcceptTerms,
      });
    },
  };
}
