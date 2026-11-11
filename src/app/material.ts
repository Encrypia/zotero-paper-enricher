import type { ItemRef, WorkIdentity } from '../contracts/identity.js';
import type { JobContext } from '../contracts/jobs.js';
import type { PaperMaterial } from '../contracts/material.js';
import type { ServiceMap } from '../contracts/services.js';
import { normalizeNoteVariants } from '../contracts/storage.js';
import type { PdfTextSource } from '../modules/abstract/index.js';
import { aiTagTerms } from '../ui/display.js';
import { buildMaterial } from '../ui/index.js';
import type { AiWindowItemInput } from '../ui/dom/ai-window.js';
import { inheritRemark } from './adapters/remark.js';
import { isSupportedItemType, resolveItemRoute, UNSUPPORTED_ITEM_MESSAGE, type ItemRoute } from './item-route.js';

export interface CollectLocalMaterialsOptions {
  inspectItem?: (item: ItemRef) => Promise<{
    itemType: string;
    hasFulltext: boolean;
    fulltextPages?: number | null;
    title?: string;
    journalTitle?: string | null;
    /** 中文条目判定用的只读字段（见 local-item-facts）。 */
    language?: string | null;
    doi?: string | null;
    university?: string | null;
    tags?: ReadonlyArray<{ tag: string }>;
  }>;
  services: ServiceMap;
  pdfText: PdfTextSource & Partial<Pick<import('./adapters/fulltext-gateway.js').CompletePdfTextSource, 'readAllPages'>>;
  /** 每篇最多抽取的页数；null 表示不限。 */
  maxPages?: number | null;
  includeFulltext?: boolean;
}

export interface LocalMaterialResult {
  identity?: WorkIdentity | null;
  abstractCharacters?: number;
  fulltextPages?: number | null;
  hasFulltext?: boolean;
  unsupportedReason?: string | null;
  /** 条目里的期刊名称原文（`publicationTitle`）；只有显示用途。 */
  journalTitle?: string | null;
  /** 条目路线：中文期刊与学位论文不走海外库。 */
  route?: ItemRoute;
  /** 学位论文的学位授予单位；中文库检索用。 */
  university?: string | null;
  /** 条目已有的词条标签；补全窗口用它判断关键词是否已有。 */
  tags?: Array<{ tag: string }>;
  item: ItemRef;
  label: string | null;
  material: PaperMaterial | null;
  notes: string[];
}

/**
 * 只用本地数据组装材料：身份解析（本地字段）+ 已存摘要 + 本地 PDF 文本。
 *
 * 不发任何网络请求，因此可以在打开窗口时同步准备好材料；
 * 缺摘要/缺全文时如实记为 `notes`，由界面提示用户先跑补全。
 */
export async function collectLocalMaterials(
  refs: readonly ItemRef[],
  ctx: JobContext,
  options: CollectLocalMaterialsOptions,
): Promise<LocalMaterialResult[]> {
  const results: LocalMaterialResult[] = [];
  let processed = 0;
  for (const ref of refs) {
    // 大收藏夹/整库时让出事件循环，避免长时间占用后让 Zotero 界面卡住。
    if (++processed % 8 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    const notes: string[] = [];
    const local = await options.inspectItem?.(ref);
    if (local && !isSupportedItemType(local.itemType)) {
      results.push({ item: ref, label: local.title ?? null, material: null, hasFulltext: local.hasFulltext, unsupportedReason: UNSUPPORTED_ITEM_MESSAGE, notes: [UNSUPPORTED_ITEM_MESSAGE] });
      continue;
    }
    const identity = await options.services.identity.resolve(ref, ctx);
    if (identity.status !== 'success' || !identity.value) {
      results.push({ item: ref, label: local?.title?.trim() || identity.value?.title || null, material: null, notes: [identity.note ?? '无法解析条目身份'] });
      continue;
    }
    let abstractText: string | null = null;
    const stored = await options.services.storage.readAbstract(ref, ctx);
    if (stored.status === 'success' && stored.value) abstractText = stored.value.text;
    if (!abstractText) notes.push('没有已保存的摘要');

    let locatedText = null;
    try {
      if (options.includeFulltext !== false) {
        if (options.maxPages === null && !options.pdfText.readAllPages) throw new Error('完整 PDF 读取通道未接线');
        const extracted = options.maxPages === null
          ? await options.pdfText.readAllPages!(ref, ctx)
          : await options.pdfText.readFirstPages(ref, options.maxPages ?? 3, ctx);
        locatedText = extracted.value ?? null;
        if (!locatedText) notes.push(extracted.note ?? '没有可用的本地全文');
      }
    } catch (error) {
      notes.push(`文本抽取失败：${error instanceof Error ? error.message : String(error)}`);
    }

    const material = buildMaterial(identity.value, abstractText, locatedText);
    results.push({
      item: ref,
      identity: identity.value,
      abstractCharacters: abstractText?.trim().length ?? 0,
      hasFulltext: local?.hasFulltext ?? material.hasFulltext,
      fulltextPages: local?.fulltextPages ?? material.pageCount,
      journalTitle: local?.journalTitle ?? identity.value.journal.title ?? null,
      university: local?.university ?? null,
      tags: local?.tags ? [...local.tags] : [],
      route: resolveItemRoute({ itemType: local?.itemType, language: local?.language, title: identity.value.title, journalTitle: local?.journalTitle ?? identity.value.journal.title, doi: local?.doi ?? identity.value.doi }),
      label: identity.value.title,
      material: material.hasAbstract || material.hasFulltext ? material : null,
      notes,
    });
  }
  return results;
}

/** 转成 AI 窗口需要的输入形状。 */
export function toAiWindowItems(entries: readonly LocalMaterialResult[]): AiWindowItemInput[] {
  return entries.map((entry) => ({
    item: entry.item,
    hasFulltext: entry.hasFulltext,
    fulltextPages: entry.fulltextPages,
    unsupportedReason: entry.unsupportedReason,
    label: entry.label ?? undefined,
    material: entry.material,
    notes: entry.notes,
  }));
}

/**
 * 补上库里已有的简记与标签，供「只补空缺」判断与列表展示。
 *
 * 简记优先取插件自己生成的版本；没有时继承 `extra` 的 `remark:` 行——这一行
 * 与其他插件（Ethereal Style、Zotero Style）共用，别的插件写过的简记因此能直接显示。
 */
export async function enrichAiItems(
  items: readonly AiWindowItemInput[],
  services: ServiceMap,
  ctx: JobContext,
): Promise<AiWindowItemInput[]> {
  const enriched: AiWindowItemInput[] = [];
  for (const entry of items) {
    const result: AiWindowItemInput = { ...entry };
    if (entry.unsupportedReason) { enriched.push(result); continue; }
    try {
      const notes = await services.storage.readNotes(entry.item, ctx);
      if ((notes.status === 'success' || notes.status === 'partial') && notes.value) {
        const variants = normalizeNoteVariants(notes.value.variants);
        const latest = variants[variants.length - 1];
        if (latest) {
          result.hasNote = true;
          result.noteSnippet = latest.note?.oneLine ?? null;
          result.noteFull = latest.note?.oneLine ?? null;
        }
      }
    } catch {
      // 读不到按“没有简记”处理，交给用户手动勾选。
    }
    if (!result.hasNote) {
      const inherited = await inheritRemark(services.storage.extra, entry.item, ctx);
      if (inherited) {
        result.hasNote = true;
        result.noteSnippet = inherited;
        result.noteFull = inherited;
      }
    }
    try {
      const keywords = await services.storage.keywords?.readItemIndex(entry.item, ctx);
      const index = keywords && keywords.status === 'success' ? keywords.value : null;
      if (index) result.keywords = aiTagTerms(index);
    } catch {
      // 同上
    }
    enriched.push(result);
  }
  return enriched;
}

/** `libraryId/itemKey → 标题` 映射，窗口脚本用它显示标题而不必再解析身份。 */
export function titlesOf(entries: readonly LocalMaterialResult[]): Record<string, string> {
  const titles: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.label) titles[`${entry.item.libraryId}/${entry.item.itemKey}`] = entry.label;
  }
  return titles;
}
