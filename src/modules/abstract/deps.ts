import type { ProviderResult } from '../../contracts/results.js';
import type { StoredAbstract } from '../../contracts/storage.js';
import type { CustomHttpSource, FieldId } from '../../contracts/settings.js';
import type { LocatedTextResult } from '../../contracts/fulltext.js';
import type { ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { WorkAffiliation } from '../../contracts/affiliation.js';
import type { SleepFn } from './http.js';

/** 读取附件前几页文本；由 12 用 fulltext 服务适配，03 不直接访问 Zotero 或兄弟模块。 */
export interface PdfTextSource {
  readFirstPages(item: ItemRef, maxPages: number, ctx: JobContext): Promise<LocatedTextResult>;
}

export interface DoiTranslationCandidate {
  doi: string | null;
  abstractNote: string | null;
  title: string | null;
  sourceUrl: string | null;
}

/** Zotero DOI 翻译器适配；实现方必须用只读模式，不保存条目、不下载附件。 */
export interface DoiTranslator {
  lookupDoi(doi: string, ctx: JobContext): Promise<DoiTranslationCandidate[]>;
}

/** 自定义来源的配置来源（prefs）；模块只读，不负责持久化。 */
export interface CustomSourceRegistry {
  list(field: FieldId): Promise<CustomHttpSource[]> | CustomHttpSource[];
}

/** 凭据读取：只能拿到值，不写日志、不落盘。未配置返回 null。 */
export type CredentialResolver = (credentialRef: string) => Promise<string | null>;

/** 只读的摘要读取能力（storage 提供），用于「已有摘要不覆盖」检查。 */
export interface AbstractReader {
  readAbstract(item: ItemRef, ctx: JobContext): Promise<ProviderResult<StoredAbstract>>;
}

/** 手动机构的持久化接口；默认内存实现，12 可替换为 storage 落盘。 */
export interface AffiliationStore {
  read(item: ItemRef, ctx?: JobContext): Promise<WorkAffiliation | null>;
  write(item: ItemRef, affiliation: WorkAffiliation, ctx?: JobContext): Promise<void>;
}

export function createMemoryAffiliationStore(): AffiliationStore {
  const map = new Map<string, WorkAffiliation>();
  const keyOf = (item: ItemRef): string => `${item.libraryId}/${item.itemKey}`;
  return {
    async read(item) {
      return map.get(keyOf(item)) ?? null;
    },
    async write(item, affiliation) {
      map.set(keyOf(item), affiliation);
    },
  };
}

export interface RetryOptions {
  attempts?: number;
  delayMs?: number;
  sleep?: SleepFn;
}
