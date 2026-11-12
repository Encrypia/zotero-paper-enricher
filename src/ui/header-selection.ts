import type { FieldSelection } from './types.js';

export interface AiHeaderSelection {
  note: boolean;
  useFulltext: boolean;
}
/** Window choices are separate from source settings and library records. */
export interface HeaderSelectionStore {
  readScan(): FieldSelection;
  writeScan(fields: FieldSelection): void;
  readAi(): AiHeaderSelection;
  writeAi(selection: AiHeaderSelection): void;
}
