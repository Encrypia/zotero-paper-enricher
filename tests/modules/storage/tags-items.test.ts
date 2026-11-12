import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createJournalIdentity, createWorkIdentity, type WorkIdentity } from '../../../src/contracts/identity.js';
import { ITEM_KEY, LIBRARY, provenance, seedItem, setup } from './helpers.js';

const ITEM = { libraryId: LIBRARY, itemKey: ITEM_KEY };

function identityOf(patch: Partial<WorkIdentity> = {}): WorkIdentity {
  return createWorkIdentity({
    item: null,
    journal: createJournalIdentity(),
    matchedBy: ['doi'],
    matchConfidence: 1,
    ...patch,
  });
}

describe('全库移除标签', () => {
  const items = [
    seedItem({ itemKey: 'A1', tags: ['pe/toread'], collections: ['C1'] }),
    seedItem({ itemKey: 'A2', tags: ['pe/toread', 'pe/keep'], collections: ['C1', 'C2'] }),
    seedItem({ itemKey: 'A3', tags: ['other'] }),
  ];

  it('生成计划：数量、样本、确认要求与撤销令牌', async () => {
    const { storage, ctx } = setup({ items });
    const result = await storage.planTagRemoval('pe/toread', ctx);
    assert.equal(result.status, 'success');
    assert.equal(result.value?.scope, 'library');
    assert.equal(result.value?.itemCount, 2);
    assert.equal(result.value?.collectionCount, 2);
    assert.equal(result.value?.sample.length, 2);
    assert.equal(result.value?.includesUserTags, false);
    assert.equal(result.value?.requiresTypedConfirmation, true);
    assert.ok(result.value?.undoToken);
  });

  it('无 pe/ 前缀的标签标记为包含用户标签', async () => {
    const { storage, ctx } = setup({ items: [seedItem({ tags: ['toread'] })] });
    const result = await storage.planTagRemoval('toread', ctx);
    assert.equal(result.status, 'success');
    assert.equal(result.value?.includesUserTags, true);
  });

  it('库里没有该标签时返回 notFound', async () => {
    const { storage, ctx } = setup();
    const result = await storage.planTagRemoval('pe/none', ctx);
    assert.equal(result.status, 'not_found');
  });

  it('确认文本与标签不一致时拒绝执行', async () => {
    const { storage, zotero, ctx } = setup({ items });
    const plan = (await storage.planTagRemoval('pe/toread', ctx)).value;
    assert.ok(plan);
    const result = await storage.removeTag(plan, 'pe/TOREAD', ctx);
    assert.equal(result.value?.status, 'denied');
    assert.match(result.value?.reason ?? '', /确认文本/);
    assert.equal(zotero.writes.length, 0);
  });

  it('确认后移除全部命中条目，并可整体撤销', async () => {
    const { storage, zotero, ctx } = setup({ items });
    const plan = (await storage.planTagRemoval('pe/toread', ctx)).value;
    assert.ok(plan);
    const result = await storage.removeTag(plan, 'pe/toread', ctx);
    assert.equal(result.value?.status, 'written');
    assert.equal(result.value?.undoToken, plan.undoToken);
    assert.equal(zotero.readRecord({ libraryId: LIBRARY, itemKey: 'A1' })?.tags.includes('pe/toread'), false);
    assert.deepEqual(zotero.readRecord({ libraryId: LIBRARY, itemKey: 'A2' })?.tags, ['pe/keep']);
    assert.deepEqual(zotero.readRecord({ libraryId: LIBRARY, itemKey: 'A3' })?.tags, ['other']);

    const undo = await storage.undo(plan.undoToken, ctx);
    assert.equal(undo.value?.status, 'written');
    assert.deepEqual(zotero.readRecord({ libraryId: LIBRARY, itemKey: 'A1' })?.tags, ['pe/toread']);
    assert.deepEqual([...(zotero.readRecord({ libraryId: LIBRARY, itemKey: 'A2' })?.tags ?? [])].sort(), [
      'pe/keep',
      'pe/toread',
    ]);
  });

  it('只读文库拒绝移除且不写任何条目', async () => {
    const { storage, zotero, ctx } = setup({ items, readOnlyLibraryIds: [LIBRARY] });
    const plan = (await storage.planTagRemoval('pe/toread', ctx)).value;
    assert.ok(plan);
    const result = await storage.removeTag(plan, 'pe/toread', ctx);
    assert.equal(result.value?.status, 'denied');
    assert.equal(zotero.writes.length, 0);
  });

  it('计划生成后标签已被手动移除时返回 skipped', async () => {
    const { storage, zotero, ctx } = setup({ items });
    const plan = (await storage.planTagRemoval('pe/toread', ctx)).value;
    assert.ok(plan);
    zotero.setTags({ libraryId: LIBRARY, itemKey: 'A1' }, []);
    zotero.setTags({ libraryId: LIBRARY, itemKey: 'A2' }, ['pe/keep']);
    const result = await storage.removeTag(plan, 'pe/toread', ctx);
    assert.equal(result.value?.status, 'skipped');
    assert.equal(zotero.writes.length, 0);
  });
});

describe('按身份新建条目 / 加入收藏夹', () => {
  it('缺少强标识（仅题名匹配）时拒绝自动入库', async () => {
    const { storage, zotero, ctx } = setup();
    const result = await storage.addItemFromIdentity(
      identityOf({ doi: null, title: '仅题名匹配的论文', matchedBy: ['title_author_year'], matchConfidence: 0.4 }),
      null,
      ctx,
    );
    assert.equal(result.value?.status, 'denied');
    assert.match(result.value?.reason ?? '', /强标识/);
    assert.equal(zotero.allRecords().length, 1);
  });

  it('同标识条目已存在时转为 already_present，不重复建条目', async () => {
    const { storage, zotero, ctx } = setup();
    const result = await storage.addItemFromIdentity(
      identityOf({ doi: 'https://doi.org/10.1000/ABC', title: '示例论文题名' }),
      null,
      ctx,
    );
    assert.equal(result.value?.status, 'already_present');
    assert.equal(result.value?.item?.itemKey, ITEM_KEY);
    assert.equal(zotero.allRecords().length, 1);
  });

  it('同标识条目存在但不在目标收藏夹时加入并返回 linked_existing', async () => {
    const { storage, zotero, ctx } = setup({
      collections: [{ libraryId: LIBRARY, collectionKey: 'C1', name: '待读' }],
    });
    const result = await storage.addItemFromIdentity(
      identityOf({ doi: '10.1000/abc', title: '示例论文题名' }),
      { libraryId: LIBRARY, collectionKey: 'C1' },
      ctx,
    );
    assert.equal(result.value?.status, 'linked_existing');
    assert.deepEqual(zotero.readRecord(ITEM)?.collections, ['C1']);

    const undo = await storage.undo(result.value?.undoToken ?? '', ctx);
    assert.equal(undo.value?.status, 'written');
    assert.deepEqual(zotero.readRecord(ITEM)?.collections, []);
  });

  it('不存在时新建条目，写入标识与来源信息，撤销可删除', async () => {
    const { storage, zotero, ctx } = setup();
    const identity = identityOf({
      doi: '10.1000/new.2026',
      pmid: '12345678',
      title: '新论文题名',
      authors: ['Li Si'],
      year: 2025,
      journal: createJournalIdentity({ issn: '0378-5955', title: '示例期刊' }),
    });
    const result = await storage.addItemFromIdentity(identity, null, ctx);
    assert.equal(result.value?.status, 'created');
    assert.ok(result.value?.item);
    const created = result.value?.item;
    assert.ok(created);
    const record = zotero.readRecord(created);
    assert.equal(record?.fields.DOI, '10.1000/new.2026');
    assert.equal(record?.fields.date, '2025');
    assert.match(record?.fields.extra ?? '', /PMID: 12345678/);
    assert.equal(record?.creators[0]?.lastName, 'Si');

    const undo = await storage.undo(result.value?.undoToken ?? '', ctx);
    assert.equal(undo.value?.status, 'written');
    assert.equal(zotero.allRecords().length, 1);
  });

  it('只读文库拒绝新建', async () => {
    const { storage, zotero, ctx } = setup({ readOnlyLibraryIds: [LIBRARY] });
    const result = await storage.addItemFromIdentity(identityOf({ doi: '10.1000/new' }), null, ctx);
    assert.equal(result.value?.status, 'denied');
    assert.equal(zotero.allRecords().length, 1);
  });

  it('目标收藏夹不存在时返回 failed，不新建条目', async () => {
    const { storage, zotero, ctx } = setup({
      collections: [{ libraryId: LIBRARY, collectionKey: 'C1', name: '待读' }],
    });
    const result = await storage.addItemFromIdentity(
      identityOf({ doi: '10.1000/new.2026' }),
      { libraryId: LIBRARY, collectionKey: 'C9' },
      ctx,
    );
    assert.equal(result.value?.status, 'failed');
    assert.match(result.value?.reason ?? '', /收藏夹不存在/);
    assert.equal(zotero.allRecords().length, 1);
  });

  it('已存在条目加入收藏夹：重复调用返回 already_present', async () => {
    const { storage, zotero, ctx } = setup({
      collections: [{ libraryId: LIBRARY, collectionKey: 'C1', name: '待读' }],
    });
    const target = { libraryId: LIBRARY, collectionKey: 'C1' };
    const first = await storage.addExistingItemToCollection(ITEM, target, ctx);
    assert.equal(first.value?.status, 'linked_existing');
    assert.deepEqual(zotero.readRecord(ITEM)?.collections, ['C1']);

    const second = await storage.addExistingItemToCollection(ITEM, target, ctx);
    assert.equal(second.value?.status, 'already_present');
  });

  it('跨文库收藏夹与不存在的收藏夹都被拒绝', async () => {
    const { storage, ctx } = setup({
      collections: [{ libraryId: LIBRARY, collectionKey: 'C1', name: '待读' }],
    });
    const crossLibrary = await storage.addExistingItemToCollection(
      ITEM,
      { libraryId: 2, collectionKey: 'C9' },
      ctx,
    );
    assert.equal(crossLibrary.value?.status, 'denied');

    const missing = await storage.addExistingItemToCollection(
      ITEM,
      { libraryId: LIBRARY, collectionKey: 'C9' },
      ctx,
    );
    assert.equal(missing.value?.status, 'failed');
    assert.match(missing.value?.reason ?? '', /收藏夹不存在/);
  });

  it('条目不在库中时返回 notFound', async () => {
    const { storage, ctx } = setup();
    const result = await storage.addExistingItemToCollection(
      { libraryId: LIBRARY, itemKey: 'MISSING' },
      { libraryId: LIBRARY, collectionKey: 'C1' },
      ctx,
    );
    assert.equal(result.status, 'not_found');
  });
});

describe('标签写入的命名空间', () => {
  it('拒绝写入非 pe/ 前缀的插件标签', async () => {
    const { storage, zotero, ctx } = setup();
    const result = await storage.writeTags(ITEM, ['toread'], ctx);
    assert.equal(result.value?.status, 'denied');
    assert.match(result.value?.reason ?? '', /命名空间/);
    assert.equal(zotero.writes.length, 0);
  });

  it('裸 kw: 前缀会被整批拒绝，必须给出 pe/kw: 完整标签名', async () => {
    const { storage, zotero, ctx } = setup();
    const denied = await storage.writeTags(ITEM, ['kw:SERS'], ctx);
    assert.equal(denied.value?.status, 'denied', 'kw:SERS 不在 pe/ 命名空间内');
    assert.equal(zotero.writes.length, 0);

    const written = await storage.writeTags(ITEM, ['pe/kw:SERS'], ctx);
    assert.equal(written.value?.status, 'written');
    assert.equal(zotero.writes.at(-1)?.operation, 'addTags');
    assert.equal(zotero.writes.at(-1)?.value, 'pe/kw:SERS');
  });

  it('全部标签已存在时返回 skipped', async () => {
    const { storage, ctx } = setup({ items: [seedItem({ tags: ['pe/keep'] })] });
    const result = await storage.writeTags(ITEM, ['pe/keep'], ctx);
    assert.equal(result.value?.status, 'skipped');
  });

  it('未提供 provenance 之外的写入仍带来源', async () => {
    const { storage, ctx } = setup();
    const result = await storage.writeTags(ITEM, ['pe/toread'], ctx);
    assert.equal(result.status, 'success');
    assert.equal(result.provenance?.provider, 'plugin-storage');
    assert.equal(result.provenance?.fetchedAt, provenance().fetchedAt);
  });
});
