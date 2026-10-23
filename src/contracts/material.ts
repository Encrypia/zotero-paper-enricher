import type { LocatedText } from './fulltext.js';
import type { WorkIdentity } from './identity.js';

/** 送入 AI 的材料种类。 */
export type MaterialKind = 'abstract' | 'fulltext';

/**
 * 供简记、关键词与推荐使用的材料。
 *
 * 约束：只有摘要时 abstractOnly 为 true，依赖全文的字段必须返回未知，
 * 不得补写猜测的实验细节；materialHash 用于在材料变化后标记旧结果。
 */
export interface PaperMaterial {
  identity: WorkIdentity;
  abstractText: string | null;
  locatedText: LocatedText | null;
  /** 材料内容的稳定哈希（sha256 十六进制）。 */
  materialHash: string;
  hasAbstract: boolean;
  hasFulltext: boolean;
  pageCount: number | null;
  abstractOnly: boolean;
  /** v1.1.2：作者关键词（来自 extra 的 keywords: 行或条目标签）。 */
  authorKeywords?: string[];
}

export type MaterialCoverage = 'fulltext' | 'abstract_only' | 'none';

export function materialCoverage(material: PaperMaterial): MaterialCoverage {
  if (material.hasFulltext) return 'fulltext';
  if (material.hasAbstract) return 'abstract_only';
  return 'none';
}

export function createPaperMaterial(
  patch: Omit<PaperMaterial, 'hasAbstract' | 'hasFulltext' | 'abstractOnly' | 'pageCount'> &
    Partial<Pick<PaperMaterial, 'hasAbstract' | 'hasFulltext' | 'abstractOnly' | 'pageCount'>>,
): PaperMaterial {
  const hasAbstract = patch.hasAbstract ?? Boolean(patch.abstractText?.trim());
  const hasFulltext = patch.hasFulltext ?? Boolean(patch.locatedText?.fragments.length);
  return {
    ...patch,
    hasAbstract,
    hasFulltext,
    pageCount: patch.pageCount ?? patch.locatedText?.pageCount ?? null,
    abstractOnly: patch.abstractOnly ?? (hasAbstract && !hasFulltext),
  };
}

/** 无法判断的字段统一写 unknownFields，禁止留空后由模型自由补全。 */
export function unknownFieldsFor(material: PaperMaterial, fulltextFields: readonly string[]): string[] {
  return material.hasFulltext ? [] : [...fulltextFields];
}
