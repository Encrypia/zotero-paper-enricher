import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { KeywordIndex } from '../../../src/contracts/keywords.js';
import type { ExtraFieldStore, KeywordStore, StorageService } from '../../../src/contracts/storage.js';
import { FieldOwnershipError } from '../../../src/modules/storage/guards.js';
import { ITEM_KEY, LIBRARY, keywordIndexFixture, seedItem, setup } from './helpers.js';

const ITEM = { libraryId: LIBRARY, itemKey: ITEM_KEY };

function extraOf(storage: StorageService): ExtraFieldStore {
  assert.ok(storage.extra, '应提供 extra 能力');
  return storage.extra;
}

function keywordsOf(storage: StorageService): KeywordStore {
  assert.ok(storage.keywords, '应提供 keywords 能力');
  return storage.keywords;
}

describe('extra 行读写（v1.1.2）', () => {
  it('没有 extra 时读取为空字符串', async () => {
    const { storage, ctx } = setup();
    const result = await extraOf(storage).readExtra(ITEM, ctx);
    assert.equal(result.status, 'success');
    assert.equal(result.value, '');
  });

  it('条目不存在时读取返回 notFound', async () => {
    const { storage, ctx } = setup();
    const result = await extraOf(storage).readExtra({ libraryId: LIBRARY, itemKey: 'MISSING' }, ctx);
    assert.equal(result.status, 'not_found');
  });

  it('追加新键行，保留原有行与注释', async () => {
    const { storage, zotero, ctx } = setup({
      items: [seedItem({ fields: { extra: 'PMID: 123\n# 用户注释' } })],
    });
    const result = await extraOf(storage).writeExtraLine(ITEM, 'remark', '一句话简记', 'overwrite', ctx);
    assert.equal(result.value?.status, 'written');
    assert.deepEqual(result.value?.writtenFields, ['extra']);
    assert.equal(zotero.readRecord(ITEM)?.fields.extra, 'PMID: 123\n# 用户注释\nremark: 一句话简记');

    const history = await storage.history(ITEM, ctx);
    const entry = history.value?.[history.value.length - 1];
    assert.equal(entry?.action, 'write_extra');
    assert.equal(entry?.field, 'extra');
    assert.ok(entry?.undoToken);
  });

  it('fill 模式不覆盖已有值', async () => {
    const { storage, zotero, ctx } = setup({ items: [seedItem({ fields: { extra: 'remark: 已有内容' } })] });
    const result = await extraOf(storage).writeExtraLine(ITEM, 'remark', '新内容', 'fill', ctx);
    assert.equal(result.value?.status, 'skipped');
    assert.match(result.value?.reason ?? '', /fill/);
    assert.equal(zotero.writes.length, 0);
  });

  it('overwrite 只替换匹配行，其他行与顺序不变', async () => {
    const { storage, zotero, ctx } = setup({
      items: [seedItem({ fields: { extra: 'A: 1\nremark: 旧内容\nB: 2' } })],
    });
    const result = await extraOf(storage).writeExtraLine(ITEM, 'remark', '新内容', 'overwrite', ctx);
    assert.equal(result.value?.status, 'written');
    assert.equal(zotero.readRecord(ITEM)?.fields.extra, 'A: 1\nremark: 新内容\nB: 2');
  });

  it('键名匹配不区分大小写，空值行可被 fill 填充', async () => {
    const { storage, zotero, ctx } = setup({ items: [seedItem({ fields: { extra: 'Remark: 旧内容\nX: 9' } })] });
    const overwritten = await extraOf(storage).writeExtraLine(ITEM, 'remark', '新内容', 'overwrite', ctx);
    assert.equal(overwritten.value?.status, 'written');
    assert.equal(zotero.readRecord(ITEM)?.fields.extra, 'remark: 新内容\nX: 9');

    zotero.setFieldValue(ITEM, 'extra', 'remark:\nX: 9');
    const filled = await extraOf(storage).writeExtraLine(ITEM, 'remark', '填充值', 'fill', ctx);
    assert.equal(filled.value?.status, 'written');
    assert.equal(zotero.readRecord(ITEM)?.fields.extra, 'remark: 填充值\nX: 9');
  });

  it('只读文库返回 denied 且不写', async () => {
    const { storage, zotero, ctx } = setup({ readOnlyLibraryIds: [LIBRARY] });
    const result = await extraOf(storage).writeExtraLine(ITEM, 'remark', '内容', 'overwrite', ctx);
    assert.equal(result.value?.status, 'denied');
    assert.equal(zotero.writes.length, 0);
  });

  it('非法键名、空值与含换行的值被拒绝', async () => {
    const { storage, ctx } = setup();
    const extra = extraOf(storage);
    assert.equal((await extra.writeExtraLine(ITEM, 'bad:key', 'x', 'overwrite', ctx)).status, 'failed');
    assert.equal((await extra.writeExtraLine(ITEM, 'remark', '   ', 'overwrite', ctx)).status, 'failed');
    assert.equal((await extra.writeExtraLine(ITEM, 'remark', 'a\nb', 'overwrite', ctx)).status, 'failed');
  });

  it('撤销恢复写入前的 extra；用户改写后撤销冲突', async () => {
    const { storage, zotero, ctx } = setup({ items: [seedItem({ fields: { extra: 'PMID: 123' } })] });
    const extra = extraOf(storage);
    const written = await extra.writeExtraLine(ITEM, 'remark', '内容', 'overwrite', ctx);
    const undo = await storage.undo(written.value?.undoToken ?? '', ctx);
    assert.equal(undo.value?.status, 'written');
    assert.equal(zotero.readRecord(ITEM)?.fields.extra, 'PMID: 123');

    const second = await extra.writeExtraLine(ITEM, 'remark', '内容', 'overwrite', ctx);
    zotero.setFieldValue(ITEM, 'extra', 'PMID: 123\nremark: 用户改过');
    const conflicted = await storage.undo(second.value?.undoToken ?? '', ctx);
    assert.equal(conflicted.value?.status, 'conflict');
    assert.equal(zotero.readRecord(ITEM)?.fields.extra, 'PMID: 123\nremark: 用户改过');
  });
});

describe('关键词词库与索引（v1.1.2）', () => {
  it('未保存时读取词库与索引都返回 notFound', async () => {
    const { storage, ctx } = setup();
    const keywords = keywordsOf(storage);
    assert.equal((await keywords.readVocabulary(ctx)).status, 'not_found');
    assert.equal((await keywords.readItemIndex(ITEM, ctx)).status, 'not_found');
  });

  it('写入并读回词库，撤销后回到未保存状态', async () => {
    const { storage, backend, ctx } = setup();
    const keywords = keywordsOf(storage);
    const index = keywordIndexFixture();
    const written = await keywords.writeVocabulary(index, ctx);
    assert.equal(written.value?.status, 'written');

    const read = await keywords.readVocabulary(ctx);
    assert.equal(read.status, 'success');
    assert.equal(read.value?.materialHash, index.materialHash);
    assert.ok(await backend.getRecord('keyword_index', 'vocabulary'));

    const undo = await storage.undo(written.value?.undoToken ?? '', ctx);
    assert.equal(undo.value?.status, 'written');
    assert.equal((await keywords.readVocabulary(ctx)).status, 'not_found');
  });

  it('按条目保存索引，只读文库也可写（插件存储）', async () => {
    const { storage, zotero, backend, ctx } = setup({ readOnlyLibraryIds: [LIBRARY] });
    const keywords = keywordsOf(storage);
    const index = keywordIndexFixture({ materialHash: 'd'.repeat(64) });
    const written = await keywords.writeItemIndex(ITEM, index, ctx);
    assert.equal(written.value?.status, 'written');
    assert.equal(zotero.writes.length, 0);

    const read = await keywords.readItemIndex(ITEM, ctx);
    assert.equal(read.status, 'success');
    assert.equal(read.value?.materialHash, index.materialHash);
    assert.ok(await backend.getRecord('keyword_index', `${LIBRARY}/${ITEM_KEY}`));

    const history = await storage.history(ITEM, ctx);
    assert.equal(history.value?.[history.value.length - 1]?.action, 'write_keyword_index');
  });

  it('条目不存在时索引读写返回 notFound', async () => {
    const { storage, ctx } = setup();
    const keywords = keywordsOf(storage);
    const missing = { libraryId: LIBRARY, itemKey: 'MISSING' };
    assert.equal((await keywords.readItemIndex(missing, ctx)).status, 'not_found');
    assert.equal((await keywords.writeItemIndex(missing, keywordIndexFixture(), ctx)).status, 'not_found');
  });

  it('载荷含越界字段时直接报错', async () => {
    const { storage, ctx } = setup();
    const keywords = keywordsOf(storage);
    const illegal = { ...keywordIndexFixture(), libraryCatalog: 'K1' } as unknown as KeywordIndex;
    await assert.rejects(() => keywords.writeVocabulary(illegal, ctx), FieldOwnershipError);
    await assert.rejects(() => keywords.writeItemIndex(ITEM, illegal, ctx), FieldOwnershipError);
  });

  it('缺少有效抓取时间时拒绝保存', async () => {
    const { storage, ctx } = setup();
    const keywords = keywordsOf(storage);
    const bad = keywordIndexFixture({
      provenance: {
        provider: 'keywords',
        sourceUrl: null,
        fetchedAt: '2023',
        schemaVersion: '1.1.2',
        method: null,
        note: null,
      },
    });
    assert.equal((await keywords.writeVocabulary(bad, ctx)).status, 'failed');
  });
});
