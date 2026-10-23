import type { AttachmentRef } from '../../contracts/fulltext.js';
import type { ItemRef } from '../../contracts/identity.js';

/**
 * Zotero 原生全文相关调用的隔离层。
 *
 * 只有四个原生入口，真实绑定由集成任务（12）实现，本模块与测试只依赖本接口：
 * - `Zotero.Attachments.getFileResolvers(item, methods, automatic)`
 * - `Zotero.Attachments.addFileFromURLs(item, urlResolvers, { onBeforeRequest, onAccessMethodStart })`
 * - `item.getAttachments()` + `attachmentContentType` + `fileExists()`
 * - `Zotero.PDFWorker.getFullText(itemID, maxPages, isPriority, password)`
 *
 * 注意：`getFileResolvers` 的默认 methods 含 `'custom'`，所以方法集合必须可配置，
 * 不能假定只有 doi/url/oa。
 */
export type ResolverMethod = 'doi' | 'url' | 'oa' | 'custom';

export interface LocalAttachmentRecord {
  attachment: AttachmentRef;
  /** 来自 `attachmentContentType`，未知为 null。 */
  contentType: string | null;
  /** 来自 `fileExists()`；false 表示只有附件记录、没有本地文件。 */
  fileExists: boolean;
}

export interface GatewayResolveHooks {
  onBeforeRequest?: (url: string, noDelay?: boolean) => void | Promise<void>;
  onAccessMethodStart?: (method: string) => void;
}

export interface PdfTextLayer {
  text: string;
  /** PDFWorker 返回的真实总页数；未知为 null，不得用其他数字填充。 */
  totalPages: number | null;
  extractedPages: number | null;
}

export interface FulltextGateway {
  /** 列出条目附件记录并逐个检查本地文件是否存在（四态判定的数据来源）。 */
  listLocalAttachments(item: ItemRef): Promise<LocalAttachmentRecord[]>;
  /** 包装 getFileResolvers；methods 与 automatic 必须原样传给原生 API。 */
  getFileResolvers(item: ItemRef, methods: readonly ResolverMethod[], automatic: boolean): Promise<unknown[]>;
  /** 包装 addFileFromURLs；仅在调用方明确允许创建附件时使用。 */
  addFileFromURLs(
    item: ItemRef,
    resolvers: readonly unknown[],
    hooks: GatewayResolveHooks,
  ): Promise<LocalAttachmentRecord | null>;
  /** 包装 PDFWorker.getFullText；无文本层、文件缺失或无法解析时返回 null。 */
  extractPdfText(attachment: AttachmentRef, maxPages: number | null): Promise<PdfTextLayer | null>;
}
