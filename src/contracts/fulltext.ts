import type { EvidenceLocator } from './evidence.js';
import type { WorkIdentity } from './identity.js';
import type { Provenance } from './provenance.js';
import type { ProviderResult } from './results.js';

/** 附件身份同样使用 libraryId + itemKey，不使用 itemID。 */
export interface AttachmentRef {
  libraryId: number;
  itemKey: string;
}

export type FulltextSource = 'local_attachment' | 'resolver' | 'publisher' | 'repository' | 'unknown';

export interface FulltextFileInfo {
  /** MIME 类型；必须来自实际响应或文件检测，不能按扩展名假定。 */
  contentType: string | null;
  byteSize: number | null;
  pageCount: number | null;
  checksum: string | null;
  isPdf: boolean;
}

export interface FulltextCandidate {
  identity: WorkIdentity;
  attachment: AttachmentRef | null;
  file: FulltextFileInfo | null;
  source: FulltextSource;
  provenance: Provenance;
  /** 有附件记录但本地文件缺失：仍然可以继续查找可访问版本。 */
  attachmentRecordOnly: boolean;
  /** 扫描件等需要 OCR 的情况；首版不提供 OCR，只如实标记。 */
  ocrRequired: boolean;
  notes: string[];
}

export type FulltextResult = ProviderResult<FulltextCandidate>;

export interface TextExtractionRequest {
  attachment: AttachmentRef;
  /** 限制抽取页数（0.1.6 的本地 PDF 摘要只读前三页）；null 表示不限。 */
  maxPages: number | null;
}

export interface TextFragment {
  fragmentId: string;
  text: string;
  locator: EvidenceLocator;
}

/**
 * 带定位的文本抽取结果，供 AI 简记、关键词与摘要提取使用。
 * 页码不可靠时必须使用章节或片段定位，禁止伪造页码。
 */
export interface LocatedText {
  fragments: TextFragment[];
  characterCount: number;
  pageCount: number | null;
  ocrRequired: boolean;
  provenance: Provenance;
}

export type LocatedTextResult = ProviderResult<LocatedText>;

export function createFulltextFileInfo(patch: Partial<FulltextFileInfo> = {}): FulltextFileInfo {
  return {
    contentType: patch.contentType ?? null,
    byteSize: patch.byteSize ?? null,
    pageCount: patch.pageCount ?? null,
    checksum: patch.checksum ?? null,
    isPdf: patch.isPdf ?? false,
  };
}
