import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentContentReader, AgentKeywordView, AgentNoteView } from '../../src/contracts/agent.js';
import type { KeywordIndex } from '../../src/contracts/keywords.js';
import type { NoteVariant } from '../../src/contracts/notes.js';
import type { ItemRef } from '../../src/contracts/identity.js';
import { fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { createHarness } from './fakes.js';

const ITEM: ItemRef = { libraryId: 1, itemKey: 'NOTE0001' };
const OTHER: ItemRef = { libraryId: 1, itemKey: 'NOTE0002' };

const variant: NoteVariant = {
  variant: 'ai_generated',
  editedAt: null,
  note: {
    oneLine: '一句话概括',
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
    model: 'gpt-test',
    promptVersion: '1',
    materialHash: 'a'.repeat(64),
    generatedAt: '2026-01-02T03:04:05.000Z',
    coverage: 'abstract_only',
    schemaVersion: '1.3.0',
  },
};

const index: KeywordIndex = {
  topics: [],
  methods: [],
  tasks: [],
  objects: [],
  datasets: [],
  metrics: [],
  conclusions: [],
  schemaVersion: '1.0.0',
  taxonomyVersion: '1',
  builtAt: '2026-01-02T03:04:05.000Z',
  materialHash: 'b'.repeat(64),
  provenance: fixtureProvenance(),
};

function reader(overrides: Partial<AgentContentReader> = {}): AgentContentReader {
  return {
    async readNote(item) {
      if (item.itemKey !== ITEM.itemKey) return null;
      return { variants: [variant], remark: '一句 remark' };
    },
    async readKeywords(item) {
      if (item.itemKey !== ITEM.itemKey) return null;
      return index;
    },
    ...overrides,
  };
}

describe('只读工具：简记与关键词', () => {
  it('get_note 返回已生成的简记与 remark，未生成时 hasNote=false', async () => {
    const harness = await createHarness({ content: reader() });
    const { client } = await harness.pair();

    const result = await harness.surface.getNote(client, [ITEM, OTHER], harness.ctx);
    assert.equal(result.status, 'success');
    const rows = result.value?.items as AgentNoteView[];
    assert.equal(rows.length, 2);

    const first = rows.find((row) => row.item.itemKey === ITEM.itemKey);
    assert.equal(first?.hasNote, true);
    assert.equal(first?.variants.length, 1);
    assert.equal(first?.variants[0]?.variant, 'ai_generated');
    assert.equal(first?.remark, '一句 remark');

    const second = rows.find((row) => row.item.itemKey === OTHER.itemKey);
    assert.equal(second?.hasNote, false);
    assert.deepEqual(second?.variants, []);
    assert.equal(second?.remark, null);
  });

  it('get_keywords 返回索引；没有索引时为 null', async () => {
    const harness = await createHarness({ content: reader() });
    const { client } = await harness.pair();

    const result = await harness.surface.getKeywords(client, [ITEM, OTHER], harness.ctx);
    assert.equal(result.status, 'success');
    const rows = result.value?.items as AgentKeywordView[];
    assert.equal(rows[0]?.index?.taxonomyVersion, '1');
    assert.equal(rows[1]?.index, null);
  });

  it('没有注入读取通道时返回 not_found 并说明原因', async () => {
    const harness = await createHarness();
    const { client } = await harness.pair();

    const note = await harness.surface.getNote(client, [ITEM], harness.ctx);
    assert.equal(note.status, 'not_found');
    assert.match(note.note ?? '', /简记/);

    const keywords = await harness.surface.getKeywords(client, [ITEM], harness.ctx);
    assert.equal(keywords.status, 'not_found');
    assert.match(keywords.note ?? '', /关键词/);
  });

  it('读取失败只跳过该条目，其余照常返回', async () => {
    const harness = await createHarness({
      content: reader({
        async readNote(item) {
          if (item.itemKey === OTHER.itemKey) throw new Error('存储损坏');
          return { variants: [variant], remark: null };
        },
      }),
    });
    const { client } = await harness.pair();

    const result = await harness.surface.getNote(client, [ITEM, OTHER], harness.ctx);
    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /1 个条目读取简记失败/);
    assert.equal(result.value?.items.length, 1);
  });

  it('已撤销的客户端读取被拒绝', async () => {
    const harness = await createHarness({ content: reader() });
    const { client } = await harness.pair();
    // surface 层按传入身份判定；HTTP 层每次从存储重新解析，撤销即时生效。
    const revoked = { ...client, revokedAt: harness.clock.now() };

    await assert.rejects(
      () => harness.surface.getNote(revoked, [ITEM], harness.ctx),
      /撤销|凭据|认证/,
    );
  });

  it('空 refs 属于无效请求', async () => {
    const harness = await createHarness({ content: reader() });
    const { client } = await harness.pair();
    await assert.rejects(() => harness.surface.getKeywords(client, [], harness.ctx), /不能为空/);
  });
});
