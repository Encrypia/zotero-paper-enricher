import type { HttpClient } from '../../../contracts/http.js';
import type { CustomHttpSource } from '../../../contracts/settings.js';
import type { MetricsLookupRequest, MetricsProvider, ProviderAvailability, ProviderLookupOutcome } from '../types.js';
import { createCustomMetricsProvider } from './custom-http.js';

/**
 * easyScholar 来源接口。
 *
 * 现状：字段与端点**未核实**（本任务离线完成，未联网调用 easyScholar）。
 * 因此模块不内置任何默认端点或字段映射，只提供 provider 接口：
 * - 用户必须显式给出端点和响应字段路径，才可能发起请求；
 * - 密钥只能通过 `credentialRef` 指向安全存储，prefs 不放密钥；
 * - 不可用（缺密钥 / 缺端点）时不发起请求、不产出任何指标。
 */
export const EASY_SCHOLAR_PROVIDER_ID = 'easyscholar';

export const EASY_SCHOLAR_UNVERIFIED_NOTE =
  'easyScholar 端点与字段尚未核实（未联网验证），必须由用户显式提供端点与响应字段路径；模块不内置默认映射';

export interface EasyScholarProviderOptions {
  client: HttpClient | null;
  /** prefs 只保存这个引用；密钥由调用方从安全存储取出后通过 credential 传入。 */
  credentialRef: string | null;
  credential?: string | null;
  endpointTemplate?: string | null;
  responsePath?: string | null;
  headers?: Record<string, string>;
  timeoutMs?: number;
  enabled?: boolean;
}

export function createEasyScholarProvider(options: EasyScholarProviderOptions): MetricsProvider {
  const availability = (): ProviderAvailability => {
    if (options.enabled === false) return { available: false, reason: '来源已停用' };
    if (!options.client) return { available: false, reason: '未注入 HTTP 客户端，不会发起请求' };
    if (!options.endpointTemplate?.trim() || !options.responsePath?.trim()) {
      return { available: false, reason: EASY_SCHOLAR_UNVERIFIED_NOTE };
    }
    const needsCredential =
      (options.credentialRef !== null && options.credentialRef !== undefined) ||
      Object.values(options.headers ?? {}).some((value) => value.includes('$credential'));
    if (needsCredential && !options.credential) {
      return { available: false, reason: '未配置 easyScholar 凭据（credentialRef），不会发起请求' };
    }
    return { available: true, reason: null };
  };

  return {
    id: EASY_SCHOLAR_PROVIDER_ID,
    label: 'easyScholar',
    kind: 'builtin',
    availability,
    async lookup(request: MetricsLookupRequest): Promise<ProviderLookupOutcome> {
      const state = availability();
      if (!state.available || !options.client) {
        return { status: 'skipped', drafts: [], error: null, note: state.reason };
      }
      const source: CustomHttpSource = {
        id: EASY_SCHOLAR_PROVIDER_ID,
        label: 'easyScholar',
        moduleId: 'metrics',
        field: 'partition',
        urlTemplate: options.endpointTemplate ?? '',
        method: 'GET',
        headers: options.headers ?? {},
        credentialRef: options.credentialRef,
        responsePath: options.responsePath ?? '',
        timeoutMs: options.timeoutMs ?? 15000,
        enabled: true,
        order: 0,
      };
      const inner = createCustomMetricsProvider({
        source,
        client: options.client,
        credential: options.credential ?? null,
        providerId: EASY_SCHOLAR_PROVIDER_ID,
        label: 'easyScholar',
        methodLabel: 'easyscholar',
      });
      const outcome = await inner.lookup(request);
      const notes = [EASY_SCHOLAR_UNVERIFIED_NOTE];
      if (options.credentialRef && !Object.values(options.headers ?? {}).some((value) => value.includes('$credential'))) {
        notes.push('已配置凭据但请求头未使用 $credential，可能无法通过鉴权');
      }
      if (outcome.note) notes.push(outcome.note);
      return { ...outcome, note: notes.join('；') };
    },
  };
}
