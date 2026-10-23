import { createJobProgress, createJobScope, type Job } from '../../../src/contracts/jobs.js';
import { createKeywordIndex, type KeywordIndex } from '../../../src/contracts/keywords.js';
import type { JournalMetric } from '../../../src/contracts/metrics.js';
import type { AiNote } from '../../../src/contracts/notes.js';
import { createMockJobContext, FIXTURE_TIME, type MockJobContext } from '../../../src/contracts/mocks/index.js';
import { createProvenance, type Provenance } from '../../../src/contracts/provenance.js';
import type { StoredMetricSet } from '../../../src/contracts/storage.js';
import { createJournalIdentity } from '../../../src/contracts/identity.js';
import { createMemoryStorageBackend, type StorageBackend } from '../../../src/modules/storage/backend.js';
import { createStorageServices } from '../../../src/modules/storage/service.js';
import type { StorageServiceOptions } from '../../../src/modules/storage/service.js';
import { createFakeZotero, type FakeItemInit, type FakeZotero } from '../../../src/modules/storage/zotero.js';

export const LIBRARY = 1;
export const ITEM_KEY = 'ITEM0001';
export const ABSTRACT_TEXT =
  '这是一段用于测试的摘要正文，长度明显超过四十个字符，用来验证写入与撤销流程不会丢失内容。';

export function provenance(patch: Partial<Provenance> = {}): Provenance {
  return createProvenance({
    provider: patch.provider ?? 'crossref',
    sourceUrl: patch.sourceUrl ?? null,
    fetchedAt: patch.fetchedAt ?? FIXTURE_TIME,
    schemaVersion: patch.schemaVersion ?? '1.1.0',
    method: patch.method ?? 'api',
    note: patch.note ?? null,
  });
}

export function seedItem(patch: Partial<FakeItemInit> = {}): FakeItemInit {
  const fields: Record<string, string | null> = {
    title: '示例论文题名',
    DOI: '10.1000/abc',
    date: '2024',
    publicationTitle: '示例期刊',
    ISSN: '0378-5955',
    abstractNote: '',
    ...(patch.fields ?? {}),
  };
  return {
    libraryId: patch.libraryId ?? LIBRARY,
    itemKey: patch.itemKey ?? ITEM_KEY,
    itemType: patch.itemType ?? 'journalArticle',
    creators: patch.creators ?? [{ firstName: 'San', lastName: 'Zhang', name: null, creatorType: 'author' }],
    tags: patch.tags ?? [],
    collections: patch.collections ?? [],
    fields,
  };
}

export interface StorageFixture {
  zotero: FakeZotero;
  backend: StorageBackend;
  storage: ReturnType<typeof createStorageServices>['storage'];
  identity: ReturnType<typeof createStorageServices>['identity'];
  ctx: MockJobContext;
}

export interface SetupOptions {
  items?: FakeItemInit[];
  readOnlyLibraryIds?: number[];
  collections?: Array<{ libraryId: number; collectionKey: string; name: string }>;
  backend?: StorageBackend;
  serviceOptions?: Partial<Omit<StorageServiceOptions, 'reader' | 'writer' | 'backend'>>;
}

export function setup(options: SetupOptions = {}): StorageFixture {
  const zotero = createFakeZotero({
    items: options.items ?? [seedItem()],
    readOnlyLibraryIds: options.readOnlyLibraryIds ?? [],
    collections: options.collections ?? [],
  });
  const backend = options.backend ?? createMemoryStorageBackend({ schemaVersion: '1.0.0' });
  const services = createStorageServices({
    reader: zotero,
    writer: zotero,
    backend,
    ...(options.serviceOptions ?? {}),
  });
  return { zotero, backend, storage: services.storage, identity: services.identity, ctx: createMockJobContext() };
}

export function metricFixture(patch: Partial<JournalMetric> = {}): JournalMetric {
  return {
    journal: createJournalIdentity({ issn: '0378-5955', title: '示例期刊' }),
    system: 'jcr_quartile',
    metricName: 'JCR 分区',
    metricYear: 2023,
    publishedVersion: 'JCR 2023',
    subject: null,
    value: null,
    quartile: 'Q1',
    topJournal: null,
    provenance: provenance({ provider: 'jcr' }),
    matchEvidence: { matchedBy: 'issn', confidence: 0.95, matchedValue: '0378-5955' },
    uncertain: false,
    ...patch,
  };
}

export function metricSet(journalKey: string, metrics: JournalMetric[] = [metricFixture()]): StoredMetricSet {
  return { journalKey, metrics, schemaVersion: '1.0.0' };
}

export function noteFixture(patch: Partial<AiNote> = {}): AiNote {
  return {
    oneLine: '一句话结论',
    problem: '研究问题',
    method: '方法',
    keyFindings: ['发现一'],
    limitations: [],
    readingValue: '值得读',
    unknownFields: [],
    evidenceRefs: ['ev-1'],
    abstractOnly: true,
    authorClaims: [],
    aiInterpretation: [],
    model: 'mock-model',
    promptVersion: 'v1',
    materialHash: 'a'.repeat(64),
    generatedAt: FIXTURE_TIME,
    coverage: 'abstract_only',
    schemaVersion: '1.1.0',
    ...patch,
  };
}

export function keywordIndexFixture(patch: Partial<KeywordIndex> = {}): KeywordIndex {
  return createKeywordIndex({
    provenance: provenance({ provider: 'keywords' }),
    materialHash: 'b'.repeat(64),
    ...patch,
  });
}

export function jobFixture(patch: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    idempotencyKey: 'run:1/ITEM0001:abstract:abc',
    status: 'running',
    scope: createJobScope({ kind: 'single_item', itemRefs: [{ libraryId: LIBRARY, itemKey: ITEM_KEY }] }),
    createdAt: FIXTURE_TIME,
    startedAt: FIXTURE_TIME,
    finishedAt: null,
    progress: createJobProgress(1),
    cancelled: false,
    ...patch,
  };
}
