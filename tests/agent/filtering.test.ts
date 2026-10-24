import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterBibliographicEntries } from '../../src/agent/selection.js';
import { createFakeLibrary, createHarness, libraryEntry, mustSucceed } from './fakes.js';

describe('非文献过滤', () => {
  it('按类型、删除、订阅、占位、子条目与其他文库排除', () => {
    const result = filterBibliographicEntries(
      [
        libraryEntry({ itemKey: 'BIB00001' }),
        libraryEntry({ itemKey: 'BIB00001' }),
        libraryEntry({ itemKey: 'NOTE0001', itemType: 'note' }),
        libraryEntry({ itemKey: 'ANNO0001', itemType: 'annotation' }),
        libraryEntry({ itemKey: 'SNAP0001', itemType: 'snapshot' }),
        libraryEntry({ itemKey: 'ATT00001', itemType: 'attachment' }),
        libraryEntry({ itemKey: 'WEB00001', itemType: 'webpage' }),
        libraryEntry({ itemKey: 'DEL00001', deleted: true }),
        libraryEntry({ itemKey: 'FEED0001', feed: true }),
        libraryEntry({ itemKey: 'PH000001', placeholder: true }),
        libraryEntry({ itemKey: 'CHILD001', parentItemKey: 'BIB00001' }),
        libraryEntry({ itemKey: 'OTHER001', libraryId: 9 }),
      ],
      1,
    );
    assert.deepEqual(result.items, [{ libraryId: 1, itemKey: 'BIB00001' }]);
    assert.equal(result.ignoredCount, 10);
  });

  it('get_items 排除附件并给出 partial 说明', async () => {
    const library = createFakeLibrary({
      entries: [
        libraryEntry({ itemKey: 'BIB00001', title: '论文一', doi: '10.1000/a' }),
        libraryEntry({ itemKey: 'ATT00001', itemType: 'attachment', parentItemKey: 'BIB00001' }),
      ],
    });
    const harness = await createHarness({ library });
    const { client } = await harness.pair();

    const result = await harness.surface.getItems(
      client,
      [
        { libraryId: 1, itemKey: 'BIB00001' },
        { libraryId: 1, itemKey: 'ATT00001' },
      ],
      harness.ctx,
    );
    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /不是文献类型/);
    assert.equal(result.value?.items.length, 1);
    assert.equal(result.value?.items[0]?.title, '论文一');
    assert.equal(result.value?.items[0]?.doi, '10.1000/a');
  });

  it('只查询非文献时返回 not_found 并说明', async () => {
    const library = createFakeLibrary({
      entries: [libraryEntry({ itemKey: 'NOTE0001', itemType: 'note' })],
    });
    const harness = await createHarness({ library });
    const { client } = await harness.pair();
    const result = await harness.surface.getItems(client, [{ libraryId: 1, itemKey: 'NOTE0001' }], harness.ctx);
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /不是文献类型/);
  });

  it('检索结果只包含文献', async () => {
    const library = createFakeLibrary({
      entries: [
        libraryEntry({ itemKey: 'BIB00001', title: '深度学习综述' }),
        libraryEntry({ itemKey: 'WEB00001', itemType: 'webpage', title: '深度学习网页' }),
      ],
    });
    const harness = await createHarness({ library });
    const { client } = await harness.pair();
    const page = mustSucceed(
      await harness.surface.searchItems(
        client,
        { text: '深度学习', collection: null, missingField: null, limit: 10 },
        harness.ctx,
      ),
    );
    assert.deepEqual(
      page.items.map((item) => item.itemKey),
      ['BIB00001'],
    );
  });

  it('显式条目补缺会跳过非文献并计入 skippedCount', async () => {
    const library = createFakeLibrary({
      entries: [
        libraryEntry({ itemKey: 'BIB00001' }),
        libraryEntry({ itemKey: 'NOTE0001', itemType: 'note' }),
      ],
    });
    const harness = await createHarness({ library, enrichment: undefined });
    const { client } = await harness.pair();

    const result = await harness.surface.startEnrichment(
      client,
      {
        requestId: 'req-filter-1',
        snapshotId: null,
        items: [
          { libraryId: 1, itemKey: 'BIB00001' },
          { libraryId: 1, itemKey: 'NOTE0001' },
        ],
        fields: ['abstract'],
        strategy: 'fill_missing',
        dryRun: true,
      },
      harness.ctx,
    );
    assert.equal(result.status, 'success');
    assert.equal(result.value?.skippedCount, 1);
    assert.equal(result.value?.itemCount, 1);
  });
});
