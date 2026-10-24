import { SCHEMA_VERSION } from './version.js';

/**
 * 来源与时间信息。每条外部数据（摘要、全文、指标、引文）都必须带上，
 * 以便 UI 显示“来源、年份、抓取时间”，并让用户区分未查询与已失败。
 */
export interface Provenance {
  /** 稳定的来源标识，例如 'crossref'、'openalex'、'local_pdf'、'manual-paste'。 */
  provider: string;
  /** 可复核的原始地址；本地附件使用 zotero:// 或库内标识，缺失为 null。 */
  sourceUrl: string | null;
  /** ISO 8601（UTC）抓取时间，不能为空。 */
  fetchedAt: string;
  /** 数据模式版本，默认取契约版本。 */
  schemaVersion: string;
  /** 取得方式，例如 'manual-paste'、'resolver'、'api'。 */
  method: string | null;
  /** 覆盖或不确定性说明，例如“分页截断”“接口仅支持名称匹配”。 */
  note: string | null;
}

export interface ProvenanceInput {
  provider: string;
  fetchedAt: string;
  sourceUrl?: string | null;
  schemaVersion?: string;
  method?: string | null;
  note?: string | null;
}

/** 抓取时间必须是带时间的 ISO 8601 字符串，避免用“抓取年份”冒充抓取时间。 */
export const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** 是否为带时间的 ISO 8601 字符串（拒绝 `2026` 这类只有年份的值）。 */
export function isIsoDateTime(value: string): boolean {
  return ISO_DATETIME_PATTERN.test(value) && Number.isFinite(Date.parse(value));
}

/** fetchedAt 必须是可解析的 ISO 8601 时间字符串。 */
export function createProvenance(input: ProvenanceInput): Provenance {
  if (!isIsoDateTime(input.fetchedAt)) {
    throw new TypeError(`provenance.fetchedAt 必须是 ISO 8601 时间: ${input.fetchedAt}`);
  }
  return {
    provider: input.provider,
    sourceUrl: input.sourceUrl ?? null,
    fetchedAt: input.fetchedAt,
    schemaVersion: input.schemaVersion ?? SCHEMA_VERSION,
    method: input.method ?? null,
    note: input.note ?? null,
  };
}
