import {orderedArticleAttachments} from './primary-pdf.js';
import {automaticPdfDisabled} from './cst-policy.js';
import { isAborted } from '../../core/index.js';
import { createProviderError } from '../../contracts/errors.js';
import type { AttachmentRef, LocatedText, LocatedTextResult } from '../../contracts/fulltext.js';
import type { ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import { createProvenance } from '../../contracts/provenance.js';
import { failed, notFound, partial, succeeded } from '../../contracts/results.js';
import type { PdfTextSource } from '../../modules/abstract/index.js';
import type { FulltextGateway, LocalAttachmentRecord, PdfTextLayer, ResolverMethod } from '../../modules/fulltext/index.js';
import { fragmentText, normalizeExtractedText } from '../../modules/fulltext/index.js';
import type { RuntimeItem, RuntimeZotero } from '../runtime.js';

function attachmentRefOf(item: RuntimeItem): AttachmentRef {
  return { libraryId: item.libraryID, itemKey: item.key };
}

function pdfProvenance(ctx: JobContext, attachment: AttachmentRef, note: string | null) {
  return createProvenance({
    provider: 'pdfworker',
    sourceUrl: `zotero://open-pdf/library/items/${attachment.itemKey}`,
    fetchedAt: ctx.now(),
    schemaVersion: '1.0.0',
    method: 'pdfworker',
    note,
  });
}

/**
 * 四个 Zotero 原生全文入口的隔离层。
 *
 * 已核对（Zotero 10.0.6）：
 * - `Zotero.Attachments.getFileResolvers(item, methods, automatic)`（默认 methods 含 `'custom'`）
 * - `Zotero.Attachments.addFileFromURLs(item, urlResolvers, { onBeforeRequest, onAccessMethodStart })`
 * - `item.getAttachments()` + `attachment.attachmentContentType` + `attachment.fileExists()`
 * - `Zotero.PDFWorker.getFullText(itemID, maxPages, isPriority, password)`；要求附件是 PDF，
 *   非 PDF 会抛错，这里转成 `null` 由调用方记为“无文本层”。
 */
export function createZoteroFulltextGateway(zotero: RuntimeZotero): FulltextGateway {
  const itemsApi = zotero.Items;
  if (!itemsApi) throw new Error('Zotero.Items 不可用');

  const resolveItem = async (ref: ItemRef): Promise<RuntimeItem | null> => {
    const item = await itemsApi.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
    return item || null;
  };

  return {
    async listLocalAttachments(item) {
      const parent = await resolveItem(item);
      if (!parent) return [];
      const records: LocalAttachmentRecord[] = [];
      for (const attachment of await orderedArticleAttachments(zotero,parent)) {
        if (!attachment || attachment.deleted) continue;
        let fileExists = false;
        try {
          fileExists = await attachment.fileExists();
        } catch {
          fileExists = false;
        }
        records.push({
          attachment: attachmentRefOf(attachment),
          contentType: attachment.attachmentContentType ?? null,
          fileExists,
        });
      }
      return records;
    },

    async getFileResolvers(item, methods, automatic) {
      const parent = await resolveItem(item);
      if (!parent) return [];
      if (automaticPdfDisabled(parent.getField('DOI'))) return [];
      const attachments = zotero.Attachments;
      if (!attachments) return [];
      return attachments.getFileResolvers(parent, [...methods] as ResolverMethod[], automatic);
    },

    async addFileFromURLs(item, resolvers, hooks) {
      const parent = await resolveItem(item);
      if (!parent) return null;
      if (automaticPdfDisabled(parent.getField('DOI'))) return null;
      const attachments = zotero.Attachments;
      if (!attachments) return null;
      const created = await attachments.addFileFromURLs(parent, [...resolvers], {
        onBeforeRequest: hooks.onBeforeRequest,
        onAccessMethodStart: hooks.onAccessMethodStart,
      });
      if (!created) return null;
      return {
        attachment: attachmentRefOf(created),
        contentType: created.attachmentContentType ?? null,
        fileExists: true,
      };
    },

    async extractPdfText(attachment, maxPages) {
      const item = await resolveItem(attachment);
      if (!item) return null;
      const worker = zotero.PDFWorker;
      if (!worker) return null;
      try {
        const result = await worker.getFullText(item.id, maxPages, false, null);
        const text = typeof result.text === 'string' ? result.text : '';
        return {
          text,
          totalPages: typeof result.totalPages === 'number' ? result.totalPages : null,
          extractedPages: typeof result.extractedPages === 'number' ? result.extractedPages : null,
        };
      } catch {
        // 非 PDF、文件缺失或解析失败：调用方按“无文本层/需 OCR”处理。
        return null;
      }
    },
  };
}

export interface PdfTextSourceOptions {
  guardedExtract?: (attachment:AttachmentRef,maxPages:number|null,ctx:JobContext)=>Promise<PdfTextLayer|null>;
  /** 已核实的正文 PDF：多条 PDF 时优先用它，避免把 SI/旧附件当正文读取。 */
  preferredAttachment?: (item: ItemRef) => Promise<AttachmentRef | null> | AttachmentRef | null;
  /** 片段上限；默认 40（与 fulltext 默认一致）。 */
  maxFragments?: number;
  fragmentSize?: number;
}

export interface CompletePdfTextSource extends PdfTextSource {
  readAllPages(item: ItemRef, ctx: JobContext): Promise<LocatedTextResult>;
}

/**
 * 供 03（摘要）使用的“读前几页文本”适配器。
 *
 * 走 fulltext 的同一个 gateway，保证扫描件判定与页码来源一致；
 * 无文本层时返回 `not_found` + 需 OCR 说明，绝不返回空文本冒充成功。
 */
export function createPdfTextSource(
  gateway: FulltextGateway,
  options: PdfTextSourceOptions = {},
): CompletePdfTextSource {
  const maxFragments = options.maxFragments ?? 40;
  const fragmentSize = options.fragmentSize ?? 1200;

  const read = async (item: ItemRef, maxPages: number | null, ctx: JobContext): Promise<LocatedTextResult> => {
      if (isAborted(ctx.signal)) return notFound<LocatedText>([], '任务已取消');
      const attachments = await gateway.listLocalAttachments(item);
      // 优先有本地文件的 PDF；没有 PDF 时不再尝试其他类型（首版只抽取 PDF）。
      const preferred = await options.preferredAttachment?.(item) ?? null;
      const candidates = attachments.filter(
        (record) => record.fileExists && (record.contentType ?? '').toLowerCase() === 'application/pdf',
      );
      const candidate = (preferred
        ? candidates.find(record => record.attachment.libraryId === preferred.libraryId && record.attachment.itemKey === preferred.itemKey)
        : undefined) ?? candidates[0];
      if (!candidate) {
        return notFound<LocatedText>([], '没有可用的本地 PDF 附件');
      }
      const layer = options.guardedExtract ? await options.guardedExtract(candidate.attachment,maxPages,ctx) : await gateway.extractPdfText(candidate.attachment, maxPages);
      if (!layer) {
        return notFound<LocatedText>([], '无法抽取文本层（文件缺失、非 PDF 或解析失败）');
      }
      if (maxPages === null && layer.totalPages !== null && layer.extractedPages !== null && layer.extractedPages < layer.totalPages) {
        return failed(createProviderError({ provider: 'pdfworker', message: 'PDF 读取未覆盖全部页面，未将部分文本作为完整全文总结' }));
      }
      const normalized = normalizeExtractedText(layer.text);
      if (!normalized.trim()) {
        return notFound<LocatedText>([], '没有可抽取的文本层，可能是扫描件，需要 OCR；首版未提供 OCR');
      }
      const fragmented = fragmentText(normalized, { maxFragments: maxPages === null ? Number.MAX_SAFE_INTEGER : maxFragments, fragmentSize });
      const note = maxPages === null ? null : `只抽取前 ${maxPages} 页`;
      const value: LocatedText = {
        fragments: fragmented.fragments,
        characterCount: fragmented.characterCount,
        pageCount: typeof layer.totalPages === 'number' ? layer.totalPages : null,
        ocrRequired: false,
        provenance: pdfProvenance(ctx, candidate.attachment, note),
      };
      const provenance = value.provenance;
      if (fragmented.truncated) {
        return partial(
          value,
          provenance,
          `只返回前 ${fragmented.fragments.length} 个片段（全文 ${fragmented.characterCount} 字符）`,
        );
      }
      return succeeded(value, provenance);
    };
  return {
    readFirstPages: (item, maxPages, ctx) => read(item, maxPages, ctx),
    readAllPages: (item, ctx) => read(item, null, ctx),
  };
}

/** 判断层结果是否可用；供测试与诊断。 */
export function isUsableTextLayer(layer: PdfTextLayer | null): boolean {
  return Boolean(layer && layer.text.trim());
}

/** 通道失败时构造统一的 failed 结果，避免各调用点各写一套。 */
export function pdfFailure(message: string) {
  return failed<LocatedText>(createProviderError({ message, provider: 'pdfworker' }));
}
