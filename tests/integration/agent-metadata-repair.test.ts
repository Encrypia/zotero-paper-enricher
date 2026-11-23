import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import type { AgentClientIdentity } from '../../src/contracts/agent.js';

/**
 * refresh_item_metadata：修复"瘦条目"（只有题名 + DOI）。
 *
 * 背景：`Ultimate phase sensitivity…` 这类条目期刊/年份/作者全空，
 * `resolveJournal()` 因此查不到刊，连期刊指标也缺。回填只写空值，可整批跑。
 */

function identity(ctx: { now(): string }): AgentClientIdentity {
  return {
    clientId: 'writer',
    displayName: 'Writer',
    pairedAt: ctx.now(),
    permissions: ['read', 'fill_missing'],
    revokedAt: null,
  };
}

const RECORD = {
  DOI: '10.1364/OE.439869',
  title: 'Ultimate phase sensitivity in surface plasmon resonance sensors',
  publicationTitle: 'Optics Express',
  ISSN: '1094-4087',
  date: '2021-06-21',
  volume: '29',
  issue: '18',
  pages: '28106-28116',
  creators: [
    { firstName: 'San', lastName: 'Zhang', creatorType: 'author' },
    { firstName: 'Si', lastName: 'Li', creatorType: 'author' },
  ],
};

test('瘦条目被回填期刊/ISSN/年份/卷期页/作者', async (t) => {
  const zotero = createFakeZotero({
    items: [
      {
        key: 'THIN0001',
        fields: { title: 'Ultimate phase sensitivity in SPR sensors', DOI: '10.1364/OE.439869' },
      },
    ],
    translateRecords: [RECORD],
  });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  t.after(() => app.stop());
  await app.start();

  const runtime = app.agent!.runtime;
  const ctx = runtime.createContext('refresh-metadata-fill');
  const result = await runtime.surface.refreshItemMetadata(
    identity(ctx),
    [{ libraryId: 1, itemKey: 'THIN0001' }],
    ctx,
  );

  assert.ok(['success', 'partial'].includes(result.status), result.error?.message ?? result.note ?? '');
  const entry = result.value?.[0];
  assert.ok(entry?.ok);
  assert.deepEqual(entry.writtenFields.sort(), ['ISSN', 'date', 'issue', 'pages', 'publicationTitle', 'volume'].sort());

  const item = zotero.findItem('THIN0001');
  assert.ok(item);
  assert.equal(item.getField('publicationTitle'), 'Optics Express');
  assert.equal(item.getField('ISSN'), '1094-4087');
  assert.equal(item.getField('date'), '2021');
  assert.equal(item.getField('volume'), '29');
  assert.equal(item.getCreators().length, 2, '作者只在原本为空时写入');
});

test('已有值不被覆盖；作者已有则跳过', async (t) => {
  const zotero = createFakeZotero({
    items: [
      {
        key: 'FULL0001',
        fields: {
          title: 'Hand-written title kept as is',
          DOI: '10.1364/OE.439869',
          publicationTitle: 'My Journal',
          date: '2020',
        },
        creators: [{ firstName: 'Existing', lastName: 'Author', creatorType: 'author' }],
      },
    ],
    translateRecords: [RECORD],
  });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  t.after(() => app.stop());
  await app.start();

  const runtime = app.agent!.runtime;
  const ctx = runtime.createContext('refresh-metadata-skip');
  const result = await runtime.surface.refreshItemMetadata(
    identity(ctx),
    [{ libraryId: 1, itemKey: 'FULL0001' }],
    ctx,
  );
  assert.ok(['success', 'partial'].includes(result.status), result.error?.message ?? '');
  const entry = result.value?.[0];
  assert.ok(entry?.ok);
  // 题名/期刊/年份已有值 → 不覆盖；ISSN/卷/期/页原本为空 → 照常回填。
  assert.ok(!entry.writtenFields.includes('title'));
  assert.ok(!entry.writtenFields.includes('publicationTitle'));
  assert.ok(!entry.writtenFields.includes('date'));

  const item = zotero.findItem('FULL0001');
  assert.ok(item);
  assert.equal(item.getField('title'), 'Hand-written title kept as is');
  assert.equal(item.getField('publicationTitle'), 'My Journal');
  assert.equal(item.getField('date'), '2020');
  assert.equal(item.getCreators()[0]?.lastName, 'Author');
});

test('缺 DOI 的条目如实报告，不猜', async (t) => {
  const zotero = createFakeZotero({
    items: [{ key: 'NODOI001', fields: { title: 'No identifier here' } }],
  });
  const app = createPaperEnricherApp({ zotero, inMemory: true });
  t.after(() => app.stop());
  await app.start();

  const runtime = app.agent!.runtime;
  const ctx = runtime.createContext('refresh-metadata-nodoi');
  const result = await runtime.surface.refreshItemMetadata(
    identity(ctx),
    [{ libraryId: 1, itemKey: 'NODOI001' }],
    ctx,
  );
  assert.equal(result.status, 'failed');
  assert.match(result.error?.message ?? '', /DOI/);
});
