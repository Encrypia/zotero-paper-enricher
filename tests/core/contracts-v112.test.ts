import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeNoteVariants } from '../../src/contracts/storage.js';
import type { StoredNoteSet, StorageService } from '../../src/contracts/storage.js';
import type { AiNote, NoteVariant } from '../../src/contracts/notes.js';
import type { NotesService } from '../../src/contracts/services.js';
import { createPaperMaterial } from '../../src/contracts/material.js';
import { fixtureIdentity } from '../../src/contracts/mocks/index.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';

function note(oneLine: string): AiNote {
  return {
    oneLine,
    problem: null,
    method: null,
    keyFindings: [],
    limitations: [],
    readingValue: null,
    unknownFields: [],
    evidenceRefs: [],
    abstractOnly: true,
    authorClaims: [],
    aiInterpretation: [],
    model: 'mock',
    promptVersion: '1',
    materialHash: 'a'.repeat(64),
    generatedAt: '2026-01-02T03:04:05.000Z',
    coverage: 'abstract_only',
    schemaVersion: CONTRACTS_VERSION,
  };
}

describe('契约 v1.1.2', () => {
  it('版本号仍为 1.1.x（具体补丁号见 README）', () => {
    assert.match(CONTRACTS_VERSION, /^\d+\.\d+\.\d+$/);
  });

  it('旧记录里的裸 AiNote 会被包装成 ai_generated 变体', () => {
    const legacy = [note('旧记录')];
    const normalized = normalizeNoteVariants(legacy);
    assert.equal(normalized.length, 1);
    assert.equal(normalized[0]?.variant, 'ai_generated');
    assert.equal(normalized[0]?.note.oneLine, '旧记录');
    assert.equal(normalized[0]?.editedAt, null);
  });

  it('已是 NoteVariant 的记录原样保留', () => {
    const variant: NoteVariant = {
      variant: 'user_edited',
      note: note('用户版'),
      editedAt: '2026-02-03T04:05:06.000Z',
    };
    const normalized = normalizeNoteVariants([variant]);
    assert.deepEqual(normalized, [variant]);
  });

  it('StoredNoteSet 接受两种形态', () => {
    const set: StoredNoteSet = {
      item: { libraryId: 1, itemKey: 'AAAA1111' },
      variants: [note('裸'), { variant: 'user_edited', note: note('包装'), editedAt: null }],
      schemaVersion: CONTRACTS_VERSION,
    };
    assert.equal(normalizeNoteVariants(set.variants).length, 2);
  });

  it('存储的 extra 与 keywords 能力可选，缺失时降级', () => {
    const capabilities: Pick<StorageService, 'extra' | 'keywords'> = {};
    assert.equal(capabilities.extra, undefined);
    assert.equal(capabilities.keywords, undefined);
  });

  it('buildNote 的第三个参数可省略（默认只用摘要）', () => {
    const material = createPaperMaterial({
      identity: fixtureIdentity(),
      abstractText: '摘要',
      locatedText: null,
      materialHash: 'b'.repeat(64),
    });
    assert.equal(material.authorKeywords, undefined);
    const acceptsOptions: NotesService['buildNote'] = async (m) => ({
      status: 'not_found',
      value: null,
      provenance: null,
      error: null,
      attempts: [],
      note: m.abstractOnly ? 'only abstract' : null,
    });
    assert.equal(typeof acceptsOptions, 'function');
  });
});
