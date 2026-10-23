/**
 * 证据定位。
 *
 * 硬性要求：
 * - 页码未知时使用 section 或 fragment 定位，禁止编造页码；
 * - 简记与关键词的每个关键结论都要引用输入材料的 evidenceId；
 * - quote 只保存原文片段，不保存模型改写内容。
 */
export type EvidenceSourceKind = 'fulltext' | 'abstract' | 'metadata' | 'provider';

export type EvidenceLocatorKind = 'page' | 'section' | 'fragment' | 'field';

export interface EvidenceLocator {
  kind: EvidenceLocatorKind;
  /** 1 起算的页码；未知为 null。 */
  page: number | null;
  /** 章节标题，例如 'Results'；未知为 null。 */
  section: string | null;
  /** 抽取片段标识（如 PDF 文本块 id），用于无法确定页码时定位。 */
  fragmentId: string | null;
  /** 字段名，用于元数据类证据。 */
  field: string | null;
  charStart: number | null;
  charEnd: number | null;
}

export interface Evidence {
  evidenceId: string;
  source: EvidenceSourceKind;
  locator: EvidenceLocator;
  /** 原文片段，最长 2000 字符；无原文片段为 null。 */
  quote: string | null;
}

function locator(kind: EvidenceLocatorKind, patch: Partial<EvidenceLocator>): EvidenceLocator {
  return {
    kind,
    page: null,
    section: null,
    fragmentId: null,
    field: null,
    charStart: null,
    charEnd: null,
    ...patch,
  };
}

export function pageLocator(page: number): EvidenceLocator {
  if (!Number.isInteger(page) || page < 1) throw new RangeError('页码必须是不小于 1 的整数');
  return locator('page', { page });
}

export function sectionLocator(section: string): EvidenceLocator {
  if (!section.trim()) throw new RangeError('章节名不能为空');
  return locator('section', { section });
}

export function fragmentLocator(fragmentId: string): EvidenceLocator {
  if (!fragmentId.trim()) throw new RangeError('片段标识不能为空');
  return locator('fragment', { fragmentId });
}

export function fieldLocator(field: string): EvidenceLocator {
  if (!field.trim()) throw new RangeError('字段名不能为空');
  return locator('field', { field });
}

/** 生成证据对象；quote 超长会截断，避免把整页正文塞进结果。 */
export function createEvidence(
  evidenceId: string,
  source: EvidenceSourceKind,
  evidenceLocator: EvidenceLocator,
  quote: string | null = null,
): Evidence {
  return {
    evidenceId,
    source,
    locator: evidenceLocator,
    quote: quote === null ? null : quote.slice(0, 2000),
  };
}
