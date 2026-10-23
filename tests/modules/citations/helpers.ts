import type { CitationDirection, CitationEdge } from '../../../src/contracts/citations.js';
import type { HttpRequestOptions, HttpClient } from '../../../src/contracts/http.js';
import { createWorkIdentity, type WorkIdentity } from '../../../src/contracts/identity.js';
import { createProvenance, type Provenance } from '../../../src/contracts/provenance.js';
import type { ModuleSettings } from '../../../src/contracts/settings.js';
import { createFieldSettings, createProviderSetting } from '../../../src/contracts/settings.js';
import { createMockSettingsStore, FIXTURE_TIME } from '../../../src/contracts/mocks/index.js';
import type {
  CitationCounts,
  CitationProvider,
  CitationProviderEdgePage,
  CitationProviderPageRequest,
} from '../../../src/modules/citations/index.js';
import { orientEdge } from '../../../src/modules/citations/index.js';

export interface RecordedRequest {
  url: string;
  options: HttpRequestOptions | undefined;
}

export interface FakeReply {
  status?: number;
  body?: unknown;
  raw?: string;
}

export type FakeHandler = (url: string, options?: HttpRequestOptions) => FakeReply | Promise<FakeReply>;

export interface FakeHttp {
  client: HttpClient;
  requests: RecordedRequest[];
}

/** 只走内存的 HttpClient；测试不得发真实网络请求。 */
export function createFakeHttp(handler: FakeHandler): FakeHttp {
  const requests: RecordedRequest[] = [];
  const client: HttpClient = {
    async request(url: string, options?: HttpRequestOptions) {
      requests.push({ url, options });
      const reply = await handler(url, options);
      return {
        status: reply.status ?? 200,
        url,
        headers: {},
        body: reply.raw ?? JSON.stringify(reply.body ?? {}),
      };
    },
    async getJson<T>(url: string, options?: HttpRequestOptions) {
      const response = await client.request(url, options);
      return { data: JSON.parse(response.body) as T, response };
    },
  };
  return { client, requests };
}

export interface ProviderSettingInput {
  id: string;
  label?: string;
  enabled?: boolean;
  order?: number;
  credentialRef?: string | null;
}

export function citationSettings(
  providers: ProviderSettingInput[],
  options: { enabled?: boolean } = {},
): ModuleSettings {
  return {
    moduleId: 'citations',
    fields: [
      createFieldSettings({
        field: 'citations',
        enabled: options.enabled ?? true,
        providers: providers.map((provider, index) =>
          createProviderSetting({
            id: provider.id,
            label: provider.label ?? provider.id,
            order: provider.order ?? index,
            enabled: provider.enabled ?? true,
            credentialRef: provider.credentialRef ?? null,
          }),
        ),
      }),
    ],
    updatedAt: FIXTURE_TIME,
  };
}

export function settingsStore(providers: ProviderSettingInput[], options: { enabled?: boolean } = {}) {
  return createMockSettingsStore([citationSettings(providers, options)]);
}

export function seedIdentity(patch: Partial<WorkIdentity> = {}): WorkIdentity {
  return createWorkIdentity({
    doi: '10.1234/seed',
    openAlexId: 'W111',
    semanticScholarId: 'seed-paper-id',
    title: 'Seed Paper',
    year: 2020,
    authors: ['Seed Author'],
    matchedBy: ['doi', 'openalex'],
    matchConfidence: 1,
    ...patch,
  });
}

export function otherIdentity(doi: string, patch: Partial<WorkIdentity> = {}): WorkIdentity {
  return createWorkIdentity({
    doi,
    title: `Work ${doi}`,
    year: 2021,
    authors: [`Author of ${doi}`],
    matchedBy: ['doi'],
    matchConfidence: 1,
    ...patch,
  });
}

export interface StubProviderOptions {
  id?: string;
  label?: string;
  supports?: (direction: CitationDirection) => boolean;
  pages?: (request: CitationProviderPageRequest) => CitationProviderEdgePage | Promise<CitationProviderEdgePage>;
  counts?: () => CitationCounts | Promise<CitationCounts>;
}

export interface StubProvider extends CitationProvider {
  readonly pageRequests: CitationProviderPageRequest[];
  readonly countRequests: number;
}

/** 可编排的假来源：用于验证分页、方向与错误处理，不触发网络。 */
export function createStubProvider(options: StubProviderOptions = {}): StubProvider {
  const pageRequests: CitationProviderPageRequest[] = [];
  let countRequests = 0;
  const provider: StubProvider = {
    id: options.id ?? 'stub',
    label: options.label ?? 'Stub',
    supports: options.supports ?? (() => true),
    pageRequests,
    get countRequests() {
      return countRequests;
    },
    async fetchPage(request) {
      pageRequests.push(request);
      if (!options.pages) {
        return { edges: [], nextCursor: null, exhausted: true, truncatedReason: null, sourceUrl: null, note: null, reportedCount: 0 };
      }
      return options.pages(request);
    },
    async fetchCounts() {
      countRequests += 1;
      if (!options.counts) return { citingWorks: null, referencedWorks: null, sourceUrl: null };
      return options.counts();
    },
  };
  return provider;
}

export function emptyPage(): CitationProviderEdgePage {
  return {
    edges: [],
    nextCursor: null,
    exhausted: true,
    truncatedReason: null,
    sourceUrl: null,
    note: null,
    reportedCount: 0,
  };
}

/** 固定抓取时间的来源信息，供不经过网络的假来源使用。 */
export function createProvenanceStub(provider: string, note: string | null = null): Provenance {
  return createProvenance({
    provider,
    sourceUrl: null,
    fetchedAt: FIXTURE_TIME,
    method: 'api',
    note,
  });
}

/** 构造一条“方向正确”的边，供来源假响应使用。 */
export function edgeFor(
  seed: WorkIdentity,
  direction: CitationDirection,
  other: WorkIdentity,
  provider: string,
): CitationEdge {
  return orientEdge(seed, direction, other, createProvenanceStub(provider));
}
