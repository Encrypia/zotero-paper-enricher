import type { HttpClient } from '../../contracts/http.js';
import type { SettingsStore } from '../../contracts/settings.js';
import type { RateLimiter } from '../../core/rate-limit.js';
import type { CitationCredentialResolver, CitationProvider, ReferenceListParser } from './types.js';
import type { StorageService } from '../../contracts/storage.js';

/** 可注入的等待函数：测试用它记录退避/限速等待而不真的等待。 */
export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface CitationServiceDependencies {
  /** 逐页保存游标与关系，下次读取后继续；所有持久化仍经 storage。 */
  storage?: Pick<StorageService, 'readCitationGraph' | 'writeCitationGraph' | 'readCitationSummary' | 'appendCitationPage'>;
  /** 读取本模块的字段开关与来源顺序；缺省时用默认顺序。 */
  settings: SettingsStore | null;
  http: HttpClient;
  /** 凭据只在调用时解析，不缓存明文。 */
  credentials?: CitationCredentialResolver;
  rateLimiter?: RateLimiter;
  /** 测试或集成可替换来源实现；默认 OpenAlex + Semantic Scholar + Crossref。 */
  providers?: CitationProvider[];
  /** PDF 参考文献解析只留接口、默认关闭。 */
  referenceParser?: ReferenceListParser;
  /** 每页请求条数，默认 50。 */
  pageSize?: number;
  /** 调用方显式分页预算；默认不限页，生产补全依靠停止与来源结束信号。 */
  maxPagesPerProvider?: number;
  timeoutMs?: number;
  /** 超时与 5xx 的尝试次数（含首次），默认 2。 */
  retryAttempts?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  sleep?: SleepFn;
  /** 命中 429 后跳过该来源的时长。 */
  blockDurationMs?: number;
}
