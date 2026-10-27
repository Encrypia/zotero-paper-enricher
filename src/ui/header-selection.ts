import type { FieldSelection } from './types.js';

export interface AiHeaderSelection {
  note: boolean;
  keywords: boolean;
  useFulltext: boolean;
  /** 新词直接进词表，不进临时容器。 */
  autoAcceptTerms: boolean;
}
/** Window choices are separate from source settings and library records. */
export interface HeaderSelectionStore {
  readScan(): FieldSelection;
  writeScan(fields: FieldSelection): void;
  readAi(): AiHeaderSelection;
  writeAi(selection: AiHeaderSelection): void;
}
