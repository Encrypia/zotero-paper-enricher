import type { AttachmentRef, LocatedText } from '../contracts/fulltext.js';
import type { JobContext } from '../contracts/jobs.js';
import { createPaperMaterial, materialCoverage, type MaterialCoverage, type PaperMaterial } from '../contracts/material.js';
import type { ServiceMap } from '../contracts/services.js';
import type { WorkIdentity } from '../contracts/identity.js';
import { itemRefKey } from '../contracts/identity.js';
import { sha256Hex } from './hash.js';
import { sanitizeForUser } from './messages.js';

/**
 * 材料组装：全文 → 摘要/文本 → 简记/关键词 → 推荐。
 *
 * 编排顺序固定：先取全文（可抽取时才抽取文本），再把摘要与带定位文本
 * 组装成 PaperMaterial 交给 notes/keywords。界面不实现抓取，只调用服务。
 */
export function materialHashOf(identity: WorkIdentity, abstractText: string | null, locatedText: LocatedText | null): string {
  const parts = [
    itemRefKey(identity.item) ?? 'external',
    identity.doi ?? '',
    identity.title ?? '',
    String(identity.year ?? ''),
    abstractText ?? '',
    locatedText ? locatedText.fragments.map((fragment) => `${fragment.fragmentId}:${fragment.text}`).join('|') : '',
  ];
  return sha256Hex(parts.join('\u0000'));
}

export function buildMaterial(
  identity: WorkIdentity,
  abstractText: string | null,
  locatedText: LocatedText | null,
): PaperMaterial {
  return createPaperMaterial({
    identity,
    abstractText,
    locatedText,
    materialHash: materialHashOf(identity, abstractText, locatedText),
  });
}

export interface CollectMaterialOptions {
  services: ServiceMap;
  attachment: AttachmentRef | null;
  /** 抽取页数上限；null 表示按模块默认。 */
  maxPages?: number | null;
}

export interface CollectedMaterial {
  material: PaperMaterial;
  coverage: MaterialCoverage;
  /** 已脱敏的说明：为什么没有全文、是否需要 OCR 等。 */
  notes: string[];
}

export async function collectMaterial(
  identity: WorkIdentity,
  abstractText: string | null,
  options: CollectMaterialOptions,
  ctx: JobContext,
): Promise<CollectedMaterial> {
  const notes: string[] = [];
  let locatedText: LocatedText | null = null;
  if (options.attachment) {
    try {
      const extracted = await options.services.fulltext.extractText(
        { attachment: options.attachment, maxPages: options.maxPages ?? null },
        ctx,
      );
      locatedText = extracted.value ?? null;
      if (!locatedText) {
        notes.push(`文本抽取未成功：${sanitizeForUser(extracted.note ?? extracted.error?.message ?? '来源未返回文本')}`);
      } else if (locatedText.ocrRequired) {
        notes.push('疑似扫描件，首版不做 OCR；简记只使用摘要。');
      }
    } catch (error) {
      notes.push(`文本抽取失败：${sanitizeForUser(String(error))}`);
    }
  } else {
    notes.push('没有可用的全文附件，只使用摘要。');
  }
  const material = buildMaterial(identity, abstractText, locatedText);
  return { material, coverage: materialCoverage(material), notes };
}
