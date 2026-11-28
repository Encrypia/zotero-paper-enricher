import {primaryLocalPdf,hasPdfAttachmentRecord} from './adapters/primary-pdf.js';
import type { ItemRef } from '../contracts/identity.js';
import type { RuntimeZotero } from './runtime.js';

/** 条目的本地只读事实；字段总是存在，缺失用 null 表示。 */
export interface LocalItemInspection {
  itemType: string;
  title?: string;
  hasFulltext: boolean;
  fulltextPages: number | null;
  /** 是否有 PDF 附件记录（文件可能还没同步到本地）。补全的「全文」列用它区分「无 PDF」与「有记录但不可用」。 */
  hasPdfRecord: boolean;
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

/** 只读条目类型、附件元数据和期刊名称，不读取 PDF 文本。 */
export async function inspectLocalItem(zotero: RuntimeZotero, ref: ItemRef): Promise<LocalItemInspection> {
  const item = await zotero.Items?.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
  if (!item) {
    return { itemType: 'unknown', hasFulltext: false, fulltextPages: null, hasPdfRecord: false, journalTitle: null, language: null, doi: null, university: null, thesisType: null, tags: [] };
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
  const attachment=await primaryLocalPdf(zotero,item);
  if(attachment){
      let fulltextPages: number | null = null;
      try {
        const pages = await zotero.Fulltext?.getPages(attachment.id);
        if (pages && Number.isInteger(pages.total) && pages.total! > 0) fulltextPages = pages.total!;
      } catch { /* Page metadata may not be indexed; never extract the PDF here. */ }
      return { itemType: item.itemType, title: item.getField('title'), hasFulltext: true, fulltextPages, hasPdfRecord: true, ...journalFields, tags };
  }
  const hasPdfRecord=await hasPdfAttachmentRecord(zotero,item);
  return {
    itemType: item.itemType,
    title: item.getField('title'),
    hasFulltext: false,
    fulltextPages: null,
    hasPdfRecord,
    ...journalFields,
    tags,
  };
}
