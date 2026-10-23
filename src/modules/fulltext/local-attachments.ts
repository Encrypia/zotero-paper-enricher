import { isPdfContentType } from './pdf-validation.js';
import type { LocalAttachmentRecord } from './gateway.js';

/**
 * 本地附件四态。
 * - readable_pdf：有 PDF 附件且本地文件存在 → 直接使用，不再下载；
 * - record_only：有 PDF 附件记录但本地文件缺失 → 继续查找可访问版本；
 * - non_pdf：只有非 PDF 附件（例如补充材料、HTML 快照）；
 * - none：没有任何附件记录。
 */
export type LocalAttachmentState = 'readable_pdf' | 'record_only' | 'non_pdf' | 'none';

export interface LocalAttachmentInspection {
  state: LocalAttachmentState;
  readablePdf: LocalAttachmentRecord | null;
  recordOnlyPdfs: LocalAttachmentRecord[];
  nonPdf: LocalAttachmentRecord[];
  notes: string[];
}

function attachmentLabel(record: LocalAttachmentRecord): string {
  return `${record.attachment.libraryId}/${record.attachment.itemKey}`;
}

export function inspectLocalAttachments(records: readonly LocalAttachmentRecord[]): LocalAttachmentInspection {
  const readablePdf = records.find((record) => isPdfContentType(record.contentType) && record.fileExists) ?? null;
  const recordOnlyPdfs = records.filter((record) => isPdfContentType(record.contentType) && !record.fileExists);
  const nonPdf = records.filter((record) => !isPdfContentType(record.contentType));
  const notes: string[] = [];

  if (readablePdf) {
    return { state: 'readable_pdf', readablePdf, recordOnlyPdfs, nonPdf, notes };
  }
  if (recordOnlyPdfs.length > 0) {
    for (const record of recordOnlyPdfs) {
      notes.push(`附件记录 ${attachmentLabel(record)} 没有本地文件，继续查找可访问版本`);
    }
    if (nonPdf.length > 0) notes.push(`另有 ${nonPdf.length} 个非 PDF 附件，不作为 PDF 全文使用`);
    return { state: 'record_only', readablePdf: null, recordOnlyPdfs, nonPdf, notes };
  }
  if (nonPdf.length > 0) {
    const types = [...new Set(nonPdf.map((record) => record.contentType ?? '未知类型'))].join('、');
    notes.push(`本地附件不是 PDF（${types}）`);
    return { state: 'non_pdf', readablePdf: null, recordOnlyPdfs, nonPdf, notes };
  }
  return { state: 'none', readablePdf: null, recordOnlyPdfs, nonPdf, notes };
}
