import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inheritRemark, readRemarkLine } from '../../src/app/adapters/remark.js';
import { enrichAiItems } from '../../src/app/material.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { notFound, succeeded } from '../../src/contracts/results.js';
import type { ExtraFieldStore } from '../../src/contracts/storage.js';

function extraStore(text: string | null): ExtraFieldStore {
  return {
    async readExtra() {
      return text === null
        ? notFound<string>([], '没有 extra')
        : succeeded(text, fixtureProvenance({ provider: 'storage' }));
    },
    async writeExtraLine() {
      throw new Error('测试不写入');
    },
  };
}

/** 插件存储里的空简记：变体为空表示没有生成过。 */
function emptyNoteSet() {
  return succeeded(
    { item: fixtureItemRef({ itemKey: 'AAAA1111' }), variants: [], schemaVersion: '1.0.0' } as never,
    fixtureProvenance({ provider: 'storage' }),
  );
}

function aiItem(itemKey = 'AAAA1111') {
  return { item: fixtureItemRef({ itemKey }), material: null, notes: [] };
}

async function enrichOnce(services: ReturnType<typeof createMockServices>['services']) {
  const items = await enrichAiItems([aiItem()], services, createMockJobContext({ jobId: 'ai-facts' }));
  assert.equal(items.length, 1);
  return items[0]!;
}

describe('继承其他插件写下的简记', () => {
  it('从 extra 的 remark 行读出简记，全角冒号也认', () => {
    assert.equal(readRemarkLine('DOI: 10.1/x\nremark: 一句话结论'), '一句话结论');
    assert.equal(readRemarkLine('remark：全角冒号'), '全角冒号');
    assert.equal(readRemarkLine('remark:   '), null);
    assert.equal(readRemarkLine('note: 别的字段'), null);
  });

  it('readRemark 读取失败或无 extra 通道时降级为 null', async () => {
    const ctx = createMockJobContext({ jobId: 'remark-read' });
    const item = fixtureItemRef();
    assert.equal(await inheritRemark(extraStore('remark: 有简记'), item, ctx), '有简记');
    assert.equal(await inheritRemark(extraStore('title: 没有简记'), item, ctx), null);
    assert.equal(await inheritRemark(extraStore(null), item, ctx), null);
    assert.equal(await inheritRemark(undefined, item, ctx), null);
  });

  it('插件没有简记时继承 remark 行', async () => {
    const mock = createMockServices();
    mock.services.storage.readNotes = async () => emptyNoteSet();
    mock.services.storage.extra = extraStore('remark: 之前用别的插件写的简记');

    const entry = await enrichOnce(mock.services);
    assert.equal(entry.hasNote, true);
    assert.equal(entry.noteSnippet, '之前用别的插件写的简记');
    assert.equal(entry.noteFull, '之前用别的插件写的简记');
  });

  it('插件自己有简记时不看 remark 行', async () => {
    const mock = createMockServices();
    mock.services.storage.readNotes = async () =>
      succeeded(
        {
          item: fixtureItemRef({ itemKey: 'AAAA1111' }),
          variants: [{ variant: 'ai_generated', editedAt: null, note: { oneLine: '插件自己的结论' } }],
          schemaVersion: '1.0.0',
        } as never,
        fixtureProvenance({ provider: 'storage' }),
      );
    mock.services.storage.extra = extraStore('remark: 别的插件的简记');

    const entry = await enrichOnce(mock.services);
    assert.equal(entry.hasNote, true);
    assert.equal(entry.noteSnippet, '插件自己的结论');
  });

  it('两边都没有简记时保持空缺', async () => {
    const mock = createMockServices();
    mock.services.storage.readNotes = async () => emptyNoteSet();
    mock.services.storage.extra = extraStore('DOI: 10.1/x');

    const entry = await enrichOnce(mock.services);
    assert.equal(entry.hasNote ?? false, false);
    assert.equal(entry.noteSnippet ?? null, null);
  });
});
