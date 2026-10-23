import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StoredMetricSet } from '../../../src/contracts/storage.js';
import { ABSTRACT_TEXT, ITEM_KEY, LIBRARY, metricFixture, metricSet, provenance, seedItem, setup } from './helpers.js';

const ITEM = { libraryId: LIBRARY, itemKey: ITEM_KEY };

describe('撤销：只撤销本插件写入且当前值未被改动的内容', () => {
  it('撤销摘要写入恢复原值并删除插件记录，重复撤销幂等', async () => {
    const { storage, backend, zotero, ctx } = setup();
    const result = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    const token = result.value?.undoToken;
    assert.ok(token);

    const undo = await storage.undo(token, ctx);
    assert.equal(undo.value?.status, 'written');
    assert.equal(zotero.readRecord(ITEM)?.fields.abstractNote, null);
    assert.equal(await backend.getRecord('abstract', `${LIBRARY}/${ITEM_KEY}`), null);

    const again = await storage.undo(token, ctx);
    assert.equal(again.value?.status, 'skipped');
    assert.match(again.value?.reason ?? '', /已执行过/);
  });

  it('用户写入后又编辑过时撤销返回 conflict，不覆盖用户内容', async () => {
    const { storage, zotero, ctx } = setup();
    const result = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    const edited = '用户在插件写完之后又手动修改的摘要内容，撤销不得覆盖它。';
    zotero.setFieldValue(ITEM, 'abstractNote', edited);

    const undo = await storage.undo(result.value?.undoToken ?? '', ctx);
    assert.equal(undo.value?.status, 'conflict');
    assert.match(undo.value?.conflictPreview ?? '', /当前值/);
    assert.equal(zotero.readRecord(ITEM)?.fields.abstractNote, edited);
  });

  it('未知撤销令牌返回 notFound', async () => {
    const { storage, ctx } = setup();
    const undo = await storage.undo('undo-does-not-exist', ctx);
    assert.equal(undo.status, 'not_found');
  });

  it('撤销记录写入恢复上一次载荷', async () => {
    const { storage, backend, ctx } = setup();
    const first = await storage.writeMetrics(metricSet('issn:0378-5955', [metricFixture({ value: 1 })]), ctx);
    assert.equal(first.value?.status, 'written');
    const second = await storage.writeMetrics(metricSet('issn:0378-5955', [metricFixture({ value: 2 })]), ctx);
    assert.ok(second.value?.undoToken);

    const undo = await storage.undo(second.value?.undoToken ?? '', ctx);
    assert.equal(undo.value?.status, 'written');
    const stored = (await backend.getRecord('metrics', 'issn:0378-5955'))?.payload as StoredMetricSet;
    assert.equal(stored.metrics[0]?.value, 1);
  });

  it('撤销标签写入恢复原标签集合', async () => {
    const { storage, zotero, ctx } = setup({ items: [seedItem({ tags: ['pe/keep'] })] });
    const written = await storage.writeTags(ITEM, ['pe/new', 'pe/keep'], ctx);
    assert.equal(written.value?.status, 'written');
    assert.deepEqual([...(zotero.readRecord(ITEM)?.tags ?? [])].sort(), ['pe/keep', 'pe/new']);

    const undo = await storage.undo(written.value?.undoToken ?? '', ctx);
    assert.equal(undo.value?.status, 'written');
    assert.deepEqual(zotero.readRecord(ITEM)?.tags, ['pe/keep']);
  });

  it('撤销时文库已变只读则返回 denied', async () => {
    const { storage, zotero, ctx } = setup({ items: [seedItem({ tags: ['pe/keep'] })] });
    const written = await storage.writeTags(ITEM, ['pe/new'], ctx);
    zotero.setReadOnly(LIBRARY, true);
    const undo = await storage.undo(written.value?.undoToken ?? '', ctx);
    assert.equal(undo.value?.status, 'denied');
  });
});

describe('历史：append-only 且字段如实填写', () => {
  it('多次写入按发生顺序累积，撤销也追加一条', async () => {
    const { storage, ctx } = setup({ items: [seedItem({ tags: ['pe/keep'] })] });
    const first = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    await storage.writeTags(ITEM, ['pe/new'], ctx);
    await storage.undo(first.value?.undoToken ?? '', ctx);

    const history = await storage.history(ITEM, ctx);
    assert.equal(history.status, 'success');
    const actions = (history.value ?? []).map((entry) => entry.action);
    assert.deepEqual(actions, ['write_abstract', 'write_tags', 'undo_write']);

    for (const entry of history.value ?? []) {
      assert.equal(entry.actor, 'plugin');
      assert.equal(entry.clientId, null);
      assert.equal(entry.requestId, ctx.jobId);
      assert.ok(entry.operationId);
      assert.match(entry.at, /^\d{4}-\d{2}-\d{2}T/);
    }
  });

  it('撤销不会删除旧历史（只追加）', async () => {
    const { storage, ctx } = setup();
    const written = await storage.writeAbstract(
      { item: ITEM, expectedCurrentValue: null, text: ABSTRACT_TEXT, provenance: provenance(), userConfirmed: false },
      ctx,
    );
    const before = (await storage.history(ITEM, ctx)).value?.length ?? 0;
    await storage.undo(written.value?.undoToken ?? '', ctx);
    const after = (await storage.history(ITEM, ctx)).value?.length ?? 0;
    assert.equal(after, before + 1);
  });

  it('条目不存在时历史查询返回 notFound', async () => {
    const { storage, ctx } = setup();
    const history = await storage.history({ libraryId: LIBRARY, itemKey: 'MISSING' }, ctx);
    assert.equal(history.status, 'not_found');
  });
});
