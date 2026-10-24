import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createScopeSelection, describeScope } from '../../src/ui/types.js';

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
});
