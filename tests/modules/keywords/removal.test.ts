import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fixtureItemRef } from '../../../src/contracts/mocks/index.js';
import { createKeywordsService } from '../../../src/modules/keywords/index.js';
import { createFakeStorage, createTestContext, testMaterial } from './helpers.js';

async function seedTerm(itemKey: string, term: string) {
  const storage = createFakeStorage();
  const service = createKeywordsService({ storage: storage.service, settings: { aiEnabled: false } });
  const ctx = createTestContext();
  const material = testMaterial({ itemKey });

  await service.proposeCandidates(
    { items: [{ material, author: { extra: `keywords: ${term}`, tags: [] } }] },
    ctx,
  );
  await service.confirmItem(
    {
      itemKey: `1/${itemKey}`,
      selections: [{ term, source: 'author', evidenceRefs: [`author:extra:keywords:${term}`] }],
    },
    ctx,
  );
  return { service, storage, ctx };
}

describe('剔除标签预览', () => {
  it('先生成计划：条目数、收藏夹数与样例都来自 storage', async () => {
    const { service, storage, ctx } = await seedTerm('ITEM0401', 'BERT');
    const preview = await service.previewTagRemoval('pe/BERT', ctx);

    assert.equal(preview.status, 'success');
    assert.deepEqual(storage.planCalls, ['pe/BERT']);
    assert.equal(preview.value?.plan.itemCount, 3);
    assert.equal(preview.value?.plan.collectionCount, 2);
    assert.equal(preview.value?.plan.sample.length, 2);
    assert.equal(preview.value?.requiresTypedConfirmation, true);
    assert.deepEqual(preview.value?.vocabularyTerms, ['BERT']);
    assert.equal(preview.value?.affectedIndexItems, 1);
    assert.match(preview.value?.note ?? '', /3 个条目、2 个收藏夹/);
  });

  it('计划包含用户标签时明确提示', async () => {
    const { service, ctx } = await seedTerm('ITEM0402', 'BERT');
    const preview = await service.previewTagRemoval('BERT', ctx);
    assert.equal(preview.value?.includesUserTags, true);
    assert.match(preview.value?.note ?? '', /包含用户标签/);
  });

  it('未注入 storage 时返回 not_requested', async () => {
    const service = createKeywordsService();
    const ctx = createTestContext();
    const preview = await service.previewTagRemoval('pe/BERT', ctx);
    assert.equal(preview.status, 'not_requested');
    assert.match(preview.note ?? '', /未注入 storage/);
  });
});

describe('剔除需要输入标签名二次确认', () => {
  it('输入不匹配时拒绝执行，且不调用 storage.removeTag', async () => {
    const { service, storage, ctx } = await seedTerm('ITEM0410', 'BERT');
    const preview = await service.previewTagRemoval('pe/BERT', ctx);
    assert.ok(preview.value);

    const result = await service.removeTag(preview.value, 'BERT', ctx);

    assert.equal(result.status, 'success');
    assert.equal(result.value?.status, 'denied');
    assert.equal(storage.removalCalls.length, 0);
    assert.equal(service.vocabularySnapshot().length, 1);
  });

  it('输入完整标签名后才执行，并同步删除词库与索引中的术语', async () => {
    const { service, storage, ctx } = await seedTerm('ITEM0411', 'BERT');
    const preview = await service.previewTagRemoval('pe/BERT', ctx);
    assert.ok(preview.value);

    const result = await service.removeTag(preview.value, 'pe/BERT', ctx);

    assert.equal(result.value?.status, 'removed');
    assert.equal(storage.removalCalls.length, 1);
    assert.equal(storage.removalCalls[0]?.typedConfirmation, 'pe/BERT');
    assert.equal(storage.removalCalls[0]?.plan.tag, 'pe/BERT');
    assert.deepEqual(result.value?.removedVocabularyTerms, ['BERT']);
    assert.equal(result.value?.updatedIndexItems, 1);
    assert.equal(service.vocabularySnapshot().length, 0);
    assert.equal(service.getIndex(fixtureItemRef({ itemKey: 'ITEM0411' })), null);
    assert.ok(result.value?.snapshotId);
  });

  it('storage 未真正写入时如实报告 failed', async () => {
    const storage = createFakeStorage({}, 'skipped');
    const service = createKeywordsService({ storage: storage.service, settings: { aiEnabled: false } });
    const ctx = createTestContext();
    const preview = await service.previewTagRemoval('pe/BERT', ctx);
    assert.ok(preview.value);

    const result = await service.removeTag(preview.value, 'pe/BERT', ctx);
    assert.equal(result.value?.status, 'failed');
    assert.match(result.value?.note ?? '', /storage 未执行剔除/);
  });

  it('任务已取消时不发起剔除', async () => {
    const { service, storage, ctx } = await seedTerm('ITEM0412', 'BERT');
    const preview = await service.previewTagRemoval('pe/BERT', ctx);
    assert.ok(preview.value);
    ctx.cancel();

    const result = await service.removeTag(preview.value, 'pe/BERT', ctx);
    assert.equal(result.status, 'cancelled');
    assert.equal(storage.removalCalls.length, 0);
    assert.equal(service.vocabularySnapshot().length, 1);
  });
});

describe('剔除可整体回滚', () => {
  it('回滚恢复词库与索引，并调用 storage.undo', async () => {
    const { service, storage, ctx } = await seedTerm('ITEM0420', 'BERT');
    const preview = await service.previewTagRemoval('pe/BERT', ctx);
    assert.ok(preview.value);
    const removed = await service.removeTag(preview.value, 'pe/BERT', ctx);
    assert.equal(service.vocabularySnapshot().length, 0);

    const snapshotId = removed.value?.snapshotId ?? '';
    const rollback = await service.rollbackTagRemoval(snapshotId, ctx);

    assert.equal(rollback.value?.status, 'rolled_back');
    assert.equal(rollback.value?.restoredVocabularyTerms, 1);
    assert.equal(rollback.value?.restoredIndexItems, 1);
    assert.deepEqual(storage.undoCalls, ['plan-undo-token']);
    assert.equal(service.vocabularySnapshot()[0]?.display, 'BERT');
    assert.deepEqual(
      service.getIndex(fixtureItemRef({ itemKey: 'ITEM0420' }))?.topics.map((term) => term.term),
      ['BERT'],
    );
  });

  it('快照不存在时返回 not_found', async () => {
    const { service, ctx } = await seedTerm('ITEM0421', 'BERT');
    const result = await service.rollbackTagRemoval('missing-snapshot', ctx);
    assert.equal(result.status, 'not_found');
  });
});
