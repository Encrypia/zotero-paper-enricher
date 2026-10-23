import { createProvenance, type Provenance } from '../../../contracts/provenance.js';
import type { JobContext } from '../../../contracts/jobs.js';
import type { EvidenceLocator } from '../../../contracts/evidence.js';
import type { HttpClient } from '../../../contracts/http.js';
import type { CustomHttpSource, ProviderSetting } from '../../../contracts/settings.js';
import type { WorkIdentity } from '../../../contracts/identity.js';
import type { DoiTranslator, PdfTextSource } from '../deps.js';
import type { RetryPolicy } from '../http.js';

export interface AbstractProviderArgs {
  identity: WorkIdentity;
  ctx: JobContext;
  http: HttpClient;
  setting: ProviderSetting;
  /** 自定义来源的完整配置；内置来源为 null。 */
  custom: CustomHttpSource | null;
  /** 已从安全存储取出的凭据值；未配置为 null。绝不写日志。 */
  credential: string | null;
  retry: RetryPolicy;
  /** 由 12 注入：读取附件前几页文本；未接入为 null。 */
  pdfText: PdfTextSource | null;
  /** 由 12 注入：Zotero DOI 翻译器（只读）；未接入为 null。 */
  doiTranslator: DoiTranslator | null;
}

export type ProviderTextOutcome =
  | {
      status: 'found';
      text: string;
      sourceUrl: string | null;
      /** provenance.method，例如 'api'、'pdf'、'translator'、'custom-http'。 */
      method: string;
      locator: EvidenceLocator | null;
      /** 是否只靠题名命中（无 DOI 校验），需要人工复核。 */
      matchedByTitleOnly: boolean;
      notes: string[];
    }
  | { status: 'not_found'; notes: string[] }
  /** 缺少必要标识符或配置，未发起请求。 */
  | { status: 'skipped'; reason: string };

export interface AbstractProvider {
  id: string;
  label: string;
  /** 没有 DOI 等强标识符时是否仍应尝试。 */
  runnableWithoutDoi: boolean;
  find(args: AbstractProviderArgs): Promise<ProviderTextOutcome>;
}

export function providerProvenance(
  provider: string,
  sourceUrl: string | null,
  method: string | null,
  ctx: JobContext,
  note: string | null = null,
): Provenance {
  return createProvenance({
    provider,
    sourceUrl,
    fetchedAt: ctx.now(),
    method,
    note,
  });
}
