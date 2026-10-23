import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import { createKeywordIndex } from '../../src/contracts/keywords.js';
import type { AiNote } from '../../src/contracts/notes.js';
import { FIXTURE_TIME, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { buildItemCard } from '../../src/ui/item-card.js';
import { metric, scanned } from './helpers.js';

function note(patch: Partial<AiNote> = {}): AiNote {
  return {
    oneLine: '一句话结论',
    problem: null,
    method: null,
    keyFindings: [],
    limitations: [],
    readingValue: null,
    unknownFields: ['method'],
    evidenceRefs: [],
    abstractOnly: true,
    authorClaims: [],
    aiInterpretation: [],
    model: 'mock',
    promptVersion: '1',
    materialHash: 'a'.repeat(64),
    generatedAt: FIXTURE_TIME,
    coverage: 'abstract_only',
    schemaVersion: CONTRACTS_VERSION,
    ...patch,
  };
}

const provenance = fixtureProvenance();

describe('条目卡片：三态与各字段', () => {
  it('未查询的字段不渲染，已查询无数据与零值区分', () => {
    const card = buildItemCard({
      scanned: scanned({
        citations: {
          status: 'success',
          value: {
            statistics: {
              work: { item: null } as never,
              perSource: [],
              preferredSource: null,
              citingWorks: 0,
              referencedWorks: null,
              coCitations: null,
              sharedReferences: null,
            },
            cachedCiting: true,
            cachedReferenced: true,
          },
          error: null,
          note: null,
        },
        metrics: { status: 'success', value: [], error: null, note: null },
      }),
    });
    const byId = new Map(card.sections.map((section) => [section.id, section.cell]));
    assert.equal(byId.get('abstract')?.tone, 'unqueried');
    assert.equal(byId.get('note')?.tone, 'unqueried');
    assert.equal(byId.get('recommendations')?.tone, 'unqueried');
    assert.match(byId.get('citations')?.text ?? '', /被引 0/);
    assert.match(byId.get('citations')?.text ?? '', /参考文献 —/);
    assert.equal(byId.get('metrics')?.text, '—，—，—');
    assert.equal(byId.get('top')?.text, '?');
  });

  it('简记与关键词按覆盖情况标注', () => {
    const card = buildItemCard({
      scanned: scanned(),
      note: { status: 'success', value: note(), error: null, note: null },
      keywords: {
        status: 'success',
        value: createKeywordIndex({
          provenance,
          topics: [
            { term: '遥感', normalized: '遥感', language: 'zh', source: 'author', evidenceRefs: [] },
            { term: '变化检测', normalized: '变化检测', language: 'zh', source: 'extracted', evidenceRefs: [] },
          ],
        }),
        error: null,
        note: null,
      },
    });
    const byId = new Map(card.sections.map((section) => [section.id, section.cell]));
    assert.equal(byId.get('note')?.tone, 'partial');
    assert.match(byId.get('note')?.hint ?? '', /仅摘要材料/);
    assert.match(byId.get('note')?.hint ?? '', /未知字段：method/);
    assert.equal(byId.get('keywords')?.text, '遥感、变化检测');
  });

  it('指标与推荐有数据时展示体系与理由', () => {
    const card = buildItemCard({
      scanned: scanned({
        metrics: { status: 'success', value: [metric('cas_major', 'Q1'), metric('jif', null, { value: 9.87 })], error: null, note: null },
      }),
      recommendations: {
        status: 'success',
        value: [
          {
            work: { item: null, title: '候选论文' } as never,
            rank: 1,
            reasons: [{ kind: 'cited_by_collection_item', count: 2, relatedItemKeys: [], direction: 'citations' }],
            scoreParts: [],
            totalScore: 0.5,
            algorithmVersion: '1',
            missingData: [],
            statusFlags: [],
            coverageNotes: [],
          },
        ],
        error: null,
        note: null,
      },
    });
    const byId = new Map(card.sections.map((section) => [section.id, section.cell]));
    assert.match(byId.get('metrics')?.text ?? '', /Q1/);
    assert.equal(byId.get('impactFactor')?.text, 'IF 9.9');
    assert.match(byId.get('recommendations')?.text ?? '', /候选论文/);
  });
});
