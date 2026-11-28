import {articlePdf,hasPdfAttachmentRecord} from './adapters/primary-pdf.js';
import type { AttachmentRef } from '../contracts/fulltext.js';
import type { ItemRef } from '../contracts/identity.js';
import type { RuntimeItem, RuntimeZotero } from './runtime.js';

/** 条目的本地只读事实；字段总是存在，缺失用 null 表示。 */
export interface LocalItemInspection {
  itemType: string;
  title?: string;
  hasFulltext: boolean;
  fulltextPages: number | null;
  /** 是否有 PDF 附件记录（文件可能还没同步到本地）。补全的「全文」列用它区分「无 PDF」与「有记录但不可用」。 */
  hasPdfRecord: boolean;
  /** 文件存在但读不出/不是 PDF 的附件数（启用了 `pdfHealth` 时才有）。 */
  damagedPdfCount: number;
  /** 损坏附件的显示名（最多两个，补齐文案用）。 */
  damagedPdfNames: string[];
  /** 期刊名称（`publicationTitle`）；每个期刊论文都有，界面只显示不写入。 */
  journalTitle: string | null;
  /** `language` 字段；中文条目通常是 `zh-CN`，用来判定走中文通道还是海外库。 */
  language: string | null;
  doi: string | null;
  /** 学位论文的学位授予单位（`university`）。 */
  university: string | null;
  /** 学位论文的学位类型（`thesisType`，例如「博士」「硕士」）。 */
  thesisType: string | null;
  /** 条目已有的词条标签（含插件自己写的 `pe/kw:`）。 */
  tags: Array<{ tag: string }>;
}

export interface LocalItemInspectOptions {
  /** 已核实的正文 PDF；有值时页数按它统计（多条 PDF 时不必用最佳附件）。 */
  preferredPdf?: AttachmentRef | null;
  /** 顺带检查所有 PDF 的可用性（读文件头，默认关闭，避免每次读库都碰磁盘）。 */
  pdfHealth?: boolean;
}

/** 只读条目类型、附件元数据和期刊名称，不读取 PDF 正文。 */
export async function inspectLocalItem(
  zotero: RuntimeZotero,
  ref: ItemRef,
  options: LocalItemInspectOptions = {},
): Promise<LocalItemInspection> {
  const item = await zotero.Items?.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
  if (!item) {
    return { itemType: 'unknown', hasFulltext: false, fulltextPages: null, hasPdfRecord: false, damagedPdfCount: 0, damagedPdfNames: [], journalTitle: null, language: null, doi: null, university: null, thesisType: null, tags: [] };
  }
  const field = (name: string): string | null => String(item.getField(name) ?? '').trim() || null;
  const tags = (item.getTags?.() ?? []).map(entry => ({ tag: entry.tag }));
  const journalFields = {
    journalTitle: field('publicationTitle'),
    language: field('language'),
    doi: field('DOI'),
    university: field('university'),
    thesisType: field('thesisType'),
  };
  const health = options.pdfHealth ? await inspectPdfHealth(zotero, item) : { count: 0, names: [] };
  const attachment = await articlePdf(zotero, item, options.preferredPdf ?? null);
  if (attachment) {
    let fulltextPages: number | null = null;
    try {
      const pages = await zotero.Fulltext?.getPages(attachment.id);
      if (pages && Number.isInteger(pages.total) && pages.total! > 0) fulltextPages = pages.total!;
    } catch { /* Page metadata may not be indexed; never extract the PDF here. */ }
    return { itemType: item.itemType, title: item.getField('title'), hasFulltext: true, fulltextPages, hasPdfRecord: true, damagedPdfCount: health.count, damagedPdfNames: health.names, ...journalFields, tags };
  }
  const hasPdfRecord = await hasPdfAttachmentRecord(zotero, item);
  return {
    itemType: item.itemType,
    title: item.getField('title'),
    hasFulltext: false,
    fulltextPages: null,
    hasPdfRecord,
    damagedPdfCount: health.count,
    damagedPdfNames: health.names,
    ...journalFields,
    tags,
  };
}

const PDF_MAGIC = '%PDF-';

/**
 * 逐份检查条目的 PDF 附件：文件存在但 0 字节、读不出、或前 1024 字节里没有 `%PDF-`
 * 的算损坏；文件根本没有同步下来的不算损坏（那是「不可用」，由 hasPdfRecord 表达）。
 */
async function inspectPdfHealth(zotero: RuntimeZotero, parent: RuntimeItem): Promise<{ count: number; names: string[] }> {
  const host = zotero.getMainWindow?.() as unknown as {
    IOUtils?: {
      stat?(path: string): Promise<{ size?: number }>;
      read?(path: string, options?: { maxBytes?: number }): Promise<Uint8Array>;
    };
  } | null;
  const io = host?.IOUtils ?? null;
  const names: string[] = [];
  let count = 0;
  for (const id of parent.getAttachments?.() ?? []) {
    let child: RuntimeItem | null = null;
    try {
      const raw = await zotero.Items?.getAsync(id);
      child = (Array.isArray(raw) ? raw[0] : raw) ?? null;
    } catch {
      child = null;
    }
    if (!child || child.deleted || child.attachmentContentType !== 'application/pdf') continue;
    let exists = false;
    try {
      exists = await child.fileExists();
    } catch {
      exists = false;
    }
    if (!exists) continue;
    const path = typeof child.getFilePath === 'function' ? child.getFilePath() : false;
    if (!path) continue;
    let damaged = false;
    try {
      const size = io?.stat ? ((await io.stat(path))?.size ?? null) : null;
      if (size === 0) {
        damaged = true;
      } else if (io?.read) {
        const bytes = await io.read(path, { maxBytes: 1024 });
        const head = new TextDecoder().decode(bytes.slice(0, 1024));
        damaged = !head.includes(PDF_MAGIC);
      }
    } catch {
      damaged = true;
    }
    if (!damaged) continue;
    count += 1;
    if (names.length < 2) {
      names.push(String(child.getField('title') || (child as RuntimeItem & { attachmentFilename?: string }).attachmentFilename || child.key));
    }
  }
  return { count, names };
}
