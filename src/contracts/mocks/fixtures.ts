import { createProvenance, type Provenance } from '../provenance.js';
import { createJournalIdentity, createWorkIdentity, type ItemRef, type WorkIdentity } from '../identity.js';
import { createEvidence, pageLocator, type Evidence } from '../evidence.js';
import { createPaperMaterial, type PaperMaterial } from '../material.js';
import type { LocatedText } from '../fulltext.js';
import { CONTRACTS_VERSION } from '../version.js';

/** 固定时间，避免测试依赖当前时钟。 */
export const FIXTURE_TIME = '2026-01-02T03:04:05.000Z';

export function fixtureProvenance(patch: Partial<Provenance> = {}): Provenance {
  return createProvenance({
    provider: patch.provider ?? 'mock',
    sourceUrl: patch.sourceUrl ?? 'https://example.invalid/work',
    fetchedAt: patch.fetchedAt ?? FIXTURE_TIME,
    schemaVersion: patch.schemaVersion ?? CONTRACTS_VERSION,
    method: patch.method ?? null,
    note: patch.note ?? null,
  });
}

export function fixtureItemRef(patch: Partial<ItemRef> = {}): ItemRef {
  return { libraryId: patch.libraryId ?? 1, itemKey: patch.itemKey ?? 'AAAA1111' };
}

export function fixtureIdentity(patch: Partial<WorkIdentity> = {}): WorkIdentity {
  return createWorkIdentity({
    item: fixtureItemRef(),
    doi: '10.1234/example.2026',
    journal: createJournalIdentity({ issn: '1234-5678', title: '示例期刊' }),
    title: '示例论文题名',
    authors: ['张三', 'Li Si'],
    year: 2026,
    matchedBy: ['zotero_item', 'doi'],
    matchConfidence: 1,
    ...patch,
  });
}

export function fixtureEvidence(evidenceId = 'ev-1', page = 1, quote: string | null = '示例原文片段'): Evidence {
  return createEvidence(evidenceId, 'fulltext', pageLocator(page), quote);
}

export function fixtureLocatedText(fragments = 3): LocatedText {
  return {
    fragments: Array.from({ length: fragments }, (_, index) => ({
      fragmentId: `fragment-${index + 1}`,
      text: `第 ${index + 1} 段示例正文。`,
      locator: pageLocator(index + 1),
    })),
    characterCount: fragments * 12,
    pageCount: fragments,
    ocrRequired: false,
    provenance: fixtureProvenance({ provider: 'mock_pdf' }),
  };
}

export function fixtureMaterial(patch: Partial<PaperMaterial> = {}): PaperMaterial {
  return createPaperMaterial({
    identity: fixtureIdentity(),
    abstractText: '示例摘要正文，用于离线模块测试。',
    locatedText: null,
    materialHash: 'a'.repeat(64),
    ...patch,
  });
}
