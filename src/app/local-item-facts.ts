import type { ItemRef } from '../contracts/identity.js';
import type { RuntimeZotero } from './runtime.js';

/** 条目的本地只读事实；字段总是存在，缺失用 null 表示。 */
export interface LocalItemInspection {
  itemType: string;
  title?: string;
  hasFulltext: boolean;
  fulltextPages: number | null;
  /** 期刊名称（`publicationTitle`）；每个期刊论文都有，界面只显示不写入。 */
  journalTitle: string | null;
}

/** 只读条目类型、附件元数据和期刊名称，不读取 PDF 文本。 */
export async function inspectLocalItem(zotero: RuntimeZotero, ref: ItemRef): Promise<LocalItemInspection> {
  const item = await zotero.Items?.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
  if (!item) {
    return { itemType: 'unknown', hasFulltext: false, fulltextPages: null, journalTitle: null };
  }
  const journalFields = {
    journalTitle: String(item.getField('publicationTitle') ?? '').trim() || null,
  };
  for (const id of item.getAttachments()) {
    const raw = await zotero.Items?.getAsync(id);
    const attachment = Array.isArray(raw) ? raw[0] : raw;
    if (attachment?.attachmentContentType === 'application/pdf' && await attachment.fileExists()) {
      let fulltextPages: number | null = null;
      try {
        const pages = await zotero.Fulltext?.getPages(id);
        if (pages && Number.isInteger(pages.total) && pages.total! > 0) fulltextPages = pages.total!;
      } catch { /* Page metadata may not be indexed; never extract the PDF here. */ }
      return { itemType: item.itemType, title: item.getField('title'), hasFulltext: true, fulltextPages, ...journalFields };
    }
  }
  return {
    itemType: item.itemType,
    title: item.getField('title'),
    hasFulltext: false,
    fulltextPages: null,
    ...journalFields,
  };
}
