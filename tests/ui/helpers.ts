import { createAbstractCandidate, type AbstractCandidate } from '../../src/contracts/abstract.js';
import { createWorkIdentity, type ItemRef } from '../../src/contracts/identity.js';
import type { JournalMetric, MetricSystem } from '../../src/contracts/metrics.js';
import { fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import type { FieldState, ScannedItem } from '../../src/ui/types.js';
import { emptyStoredFacts } from '../../src/ui/types.js';

/** 构造扫描行的测试夹具；只含界面需要的字段，不访问服务。 */
export function scanned(
  overrides: Partial<ScannedItem> & { itemKey?: string } = {},
): ScannedItem {
  const { itemKey, ...rest } = overrides;
  const item: ItemRef = overrides.item ?? fixtureItemRef({ itemKey: itemKey ?? 'AAAA1111' });
  const identity = createWorkIdentity({
    item,
    doi: '10.1234/example.2026',
    title: `题名 ${item.itemKey}`,
    authors: ['张三'],
    year: 2026,
    matchedBy: ['zotero_item', 'doi'],
    matchConfidence: 1,
    journal: { issn: '1234-5678', issnL: null, title: '示例期刊', aliases: [] },
  });
  return {
    item,
    label: `文献 ${item.itemKey}`,
    year: 2026,
    journalTitle: '示例期刊',
    journalName: '示例期刊',
    identity: { status: 'success', value: identity, error: null, note: null },
    existingAbstract: null,
    existingKeywords: [],
    keywords: { status: 'not_requested', value: null, error: null, note: null },
    abstract: { status: 'not_requested', value: null, error: null, note: null },
    fulltext: { status: 'not_requested', value: null, error: null, note: null },
    citations: { status: 'not_requested', value: null, error: null, note: null },
    metrics: { status: 'not_requested', value: null, error: null, note: null },
    stored: emptyStoredFacts(),
    localFulltext: false,
    localFulltextPages: null,
    metricsFromCache: false,
    ...rest,
  };
}

export function abstractCandidate(text = '这是用于测试的候选摘要正文。'.repeat(4), needsReview = false): AbstractCandidate {
  return createAbstractCandidate({
    identity: createWorkIdentity({ title: '题名' }),
    text,
    provenance: fixtureProvenance({ provider: 'crossref' }),
    needsReview,
    reviewReason: needsReview ? '仅题名匹配' : null,
  });
}

export function metric(
  system: MetricSystem,
  quartile: string | null,
  patch: Partial<JournalMetric> = {},
): JournalMetric {
  return {
    journal: { issn: '1234-5678', issnL: null, title: '示例期刊', aliases: [] },
    system,
    metricName: system,
    metricYear: 2025,
    publishedVersion: '2025',
    subject: null,
    value: null,
    quartile,
    topJournal: null,
    provenance: fixtureProvenance(),
    matchEvidence: { matchedBy: 'issn', confidence: 1, matchedValue: '1234-5678' },
    uncertain: false,
    ...patch,
  };
}

export function stateOf<T>(status: FieldState<T>['status'], value: T | null, note: string | null = null): FieldState<T> {
  return { status, value, error: null, note };
}
