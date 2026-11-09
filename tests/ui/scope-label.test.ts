import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createScopeSelection, describeScope, scopeToJobScope, validateScope } from '../../src/ui/types.js';

describe('范围文案', () => {
  it('收藏夹显示名称而不是 collectionKey', () => {
    const scope = createScopeSelection({
      mode: 'collection',
      collection: { libraryId: 1, collectionKey: 'JZ4T7L7K' },
      collectionLabel: '毕业论文',
      items: [{ libraryId: 1, itemKey: 'AAAA1111' }],
    });
    assert.equal(describeScope(scope), '收藏夹 毕业论文（仅当前收藏夹，1 篇）');
  });

  it('没有名称时退回 collectionKey，不显示空白', () => {
    const scope = createScopeSelection({
      mode: 'collection_recursive',
      collection: { libraryId: 1, collectionKey: 'JZ4T7L7K' },
    });
    assert.equal(describeScope(scope), '收藏夹 JZ4T7L7K（含子收藏夹，0 篇）');
  });

  it('所选条目模式不涉及收藏夹名称', () => {
    const scope = createScopeSelection({
      mode: 'selected_items',
      items: [{ libraryId: 1, itemKey: 'AAAA1111' }],
      collectionLabel: '毕业论文',
    });
    assert.equal(describeScope(scope), '所选条目（1 篇）');
  });

  it('整个文库模式显示文库名与全部篇数，且不再要求选收藏夹', () => {
    const scope = createScopeSelection({
      mode: 'library',
      items: [{ libraryId: 1, itemKey: 'AAAA1111' }, { libraryId: 1, itemKey: 'BBBB2222' }],
      collectionLabel: '我的文库',
    });
    assert.deepEqual(validateScope(scope), [], '右键整个文库不应报未选择收藏夹');
    assert.equal(describeScope(scope), '我的文库（全部 2 篇）');
  });

  it('文库为空时给出明确原因；文库范围按所选条目提交任务', () => {
    const empty = createScopeSelection({ mode: 'library', items: [] });
    assert.equal(validateScope(empty).length, 1);
    assert.match(validateScope(empty)[0]!, /文库中没有可处理的文献/);
    assert.equal(describeScope(empty), '整个文库（0 篇）');
    const job = scopeToJobScope(createScopeSelection({ mode: 'library', items: [{ libraryId: 1, itemKey: 'AAAA1111' }] }));
    assert.equal(job.kind, 'selected_items', '文库范围按条目清单提交，不伪造收藏夹');
    assert.equal(job.collection, null);
  });

  it('收藏夹模式缺 collection 才提示选择收藏夹', () => {
    assert.match(validateScope(createScopeSelection({ mode: 'collection' }))[0]!, /收藏夹/);
    assert.match(validateScope(createScopeSelection({ mode: 'collection_recursive' }))[0]!, /收藏夹/);
  });
});
