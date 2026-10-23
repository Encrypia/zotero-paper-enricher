import type { ItemRef } from '../contracts/identity.js';
import type { JobContext } from '../contracts/jobs.js';
import type { PaperMaterial } from '../contracts/material.js';
import type { ServiceMap } from '../contracts/services.js';
import type { PdfTextSource } from '../modules/abstract/index.js';
import { buildMaterial } from '../ui/index.js';
import type { AiWindowItemInput } from '../ui/dom/ai-window.js';

export interface CollectLocalMaterialsOptions {
  services: ServiceMap;
  pdfText: PdfTextSource;
  /** 每篇最多抽取的页数；null 表示不限。 */
  maxPages?: number | null;
}

export interface LocalMaterialResult {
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
  for (const ref of refs) {
    const notes: string[] = [];
    const identity = await options.services.identity.resolve(ref, ctx);
    if (identity.status !== 'success' || !identity.value) {
      results.push({ item: ref, label: null, material: null, notes: ['无法解析条目身份'] });
      continue;
    }
    let abstractText: string | null = null;
    const stored = await options.services.storage.readAbstract(ref, ctx);
    if (stored.status === 'success' && stored.value) abstractText = stored.value.text;
    if (!abstractText) notes.push('没有已保存的摘要');

    let locatedText = null;
    try {
      const extracted = await options.pdfText.readFirstPages(ref, options.maxPages ?? 3, ctx);
      locatedText = extracted.value ?? null;
      if (!locatedText) notes.push(extracted.note ?? '没有可用的本地全文');
    } catch (error) {
      notes.push(`文本抽取失败：${error instanceof Error ? error.message : String(error)}`);
    }

    const material = buildMaterial(identity.value, abstractText, locatedText);
    results.push({
      item: ref,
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
    label: entry.label ?? undefined,
    material: entry.material,
    notes: entry.notes,
  }));
}

/** `libraryId/itemKey → 标题` 映射，窗口脚本用它显示标题而不必再解析身份。 */
export function titlesOf(entries: readonly LocalMaterialResult[]): Record<string, string> {
  const titles: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.label) titles[`${entry.item.libraryId}/${entry.item.itemKey}`] = entry.label;
  }
  return titles;
}
