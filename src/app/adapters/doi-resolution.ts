import { assessDoi, normalizeDoiText } from '../../contracts/identity.js';
import type { HttpClient } from '../../contracts/http.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from './prefs.js';

/**
 * DOI 能不能真正解析。
 *
 * `assessDoi()` 只判格式：`10.1364/col.17.020007` 这种格式完全合法、却没在 doi.org 注册的 DOI
 * 会被当成有效，用户点链接才发现「DOI 未找到」。这里补上这一层：问 doi.org 的 handle API，
 * 并把结论缓存起来，避免每次展开条目都重新请求。
 */
export type DoiResolutionStatus = 'valid' | 'not_found' | 'invalid' | 'unknown';

export interface DoiResolution {
  status: DoiResolutionStatus;
  doi: string;
  /** 可直接显示给用户的一句话；有效时为 null（不必打扰）。 */
  reason: string | null;
  checkedAt: string;
}

const CACHE_KEY = 'doi.resolution';
/** 结论缓存 30 天：DOI 注册状态很少变，但写错的 DOI 修好后要能重新判定。 */
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function describeDoiResolution(status: DoiResolutionStatus, detail: string | null = null): string {
  switch (status) {
    case 'valid':
      return 'DOI 可解析';
    case 'not_found':
      return 'doi.org 未找到该 DOI（可能写错或未注册）';
    case 'invalid':
      return detail ?? 'DOI 无效';
    default:
      return '未能确认该 DOI（网络问题，稍后可再试）';
  }
}

interface CacheEntry {
  status: DoiResolutionStatus;
  at: string;
}

export interface DoiResolutionCheckerOptions {
  http: HttpClient;
  prefs: PrefAccess;
  now?: () => string;
  ttlMs?: number;
  timeoutMs?: number;
}

export function createDoiResolutionChecker(options: DoiResolutionCheckerOptions) {
  const now = options.now ?? (() => new Date().toISOString());
  const ttl = options.ttlMs ?? DEFAULT_TTL_MS;
  const timeoutMs = options.timeoutMs ?? 15_000;
  let cache: Record<string, CacheEntry> | null = null;
  const read = (): Record<string, CacheEntry> => {
    cache ??= readJsonPref<Record<string, CacheEntry>>(options.prefs, CACHE_KEY, {});
    return cache;
  };
  const fresh = (entry: CacheEntry, at: string): boolean => {
    const checked = Date.parse(entry.at);
    const current = Date.parse(at);
    return Number.isFinite(checked) && Number.isFinite(current) && current - checked < ttl;
  };

  return {
    async check(input: string, signal?: AbortSignal): Promise<DoiResolution> {
      const at = now();
      const assessment = assessDoi(input);
      const doi = assessment.normalized ?? normalizeDoiText(input) ?? '';
      // 示例/测试 DOI 与格式错误根本不查网络：结论本身就是「无效」。
      if (assessment.validity === 'placeholder' || assessment.validity === 'malformed') {
        return { status: 'invalid', doi, reason: assessment.reason, checkedAt: at };
      }
      if (!doi) return { status: 'invalid', doi, reason: '条目没有 DOI', checkedAt: at };
      const cached = read()[doi];
      if (cached && fresh(cached, at)) {
        return { status: cached.status, doi, reason: describeDoiResolution(cached.status), checkedAt: cached.at };
      }
      let status: DoiResolutionStatus = 'unknown';
      try {
        const response = await options.http.request(`https://doi.org/api/handles/${doi}`, {
          timeoutMs,
          headers: { accept: 'application/json' },
          maxBytes: 64 * 1024,
          ...(signal ? { signal } : {}),
        });
        if (response.status === 200) status = 'valid';
        else if (response.status === 404) status = 'not_found';
        // 其它状态（429/5xx）当作「未知」，不写进缓存，免得把临时故障记成结论。
      } catch {
        status = 'unknown';
      }
      if (status !== 'unknown') {
        read()[doi] = { status, at };
        writeJsonPref(options.prefs, CACHE_KEY, cache ?? {});
      }
      return { status, doi, reason: describeDoiResolution(status), checkedAt: at };
    },
  };
}

export type DoiResolutionChecker = ReturnType<typeof createDoiResolutionChecker>;
