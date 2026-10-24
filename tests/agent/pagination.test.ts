import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_AGENT_PAGE_SIZE } from '../../src/contracts/agent.js';
import {
  createFakeEnrichment,
  createFakeLibrary,
  createHarness,
  libraryEntry,
  mustSucceed,
} from './fakes.js';
import { startRequest } from './request-helpers.js';

describe('游标分页', () => {
  it('search_items 逐页返回并在末页给出 null 游标', async () => {
    const entries = Array.from({ length: 5 }, (_, index) =>
      libraryEntry({ itemKey: `BIB0000${index + 1}`, title: `分页论文 ${index + 1}` }),
    );
    const harness = await createHarness({
      library: createFakeLibrary({ entries }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();

    const first = mustSucceed(
      await harness.surface.searchItems(
        client,
        { text: '分页论文', collection: null, missingField: null, limit: 2 },
        harness.ctx,
      ),
    );
    assert.equal(first.items.length, 2);
    assert.ok(first.nextCursor);

    const second = mustSucceed(
      await harness.surface.searchItemsPage(
        client,
        { text: '分页论文', collection: null, missingField: null, limit: 2, cursor: first.nextCursor },
        harness.ctx,
      ),
    );
    assert.equal(second.items.length, 2);
    assert.ok(second.nextCursor);

    const third = mustSucceed(
      await harness.surface.searchItemsPage(
        client,
        { text: '分页论文', collection: null, missingField: null, limit: 2, cursor: second.nextCursor },
        harness.ctx,
      ),
    );
    assert.equal(third.items.length, 1);
    assert.equal(third.nextCursor, null);

    const seen = new Set(
      [...first.items, ...second.items, ...third.items].map((item) => item.itemKey),
    );
    assert.equal(seen.size, 5);
  });

  it('limit 被收敛到契约上限', async () => {
    const entries = Array.from({ length: 3 }, (_, index) =>
      libraryEntry({ itemKey: `BIB0000${index + 1}` }),
    );
    const library = createFakeLibrary({ entries });
    const harness = await createHarness({ library, enrichment: createFakeEnrichment() });
    const { client } = await harness.pair();

    const page = mustSucceed(
      await harness.surface.searchItems(
        client,
        { text: null, collection: null, missingField: null, limit: 10_000 },
        harness.ctx,
      ),
    );
    assert.equal(page.nextCursor, null);
    assert.equal(library.searchCalls[0]?.limit, MAX_AGENT_PAGE_SIZE + 1);
    assert.ok(page.items.length <= MAX_AGENT_PAGE_SIZE);
  });

  it('query_activity 按游标分页，且只返回当前客户端的事件', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({
        entries: [
          libraryEntry({ itemKey: 'BIB00001' }),
          libraryEntry({ itemKey: 'BIB00002' }),
          libraryEntry({ itemKey: 'BIB00003' }),
        ],
      }),
      enrichment: createFakeEnrichment(),
    });
    const owner = await harness.pair('分页客户端');
    const other = await harness.pair('其他客户端');
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        owner.client,
        startRequest({
          requestId: 'req-page-1',
          items: [
            { libraryId: 1, itemKey: 'BIB00001' },
            { libraryId: 1, itemKey: 'BIB00002' },
            { libraryId: 1, itemKey: 'BIB00003' },
          ],
        }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();

    const baseQuery = {
      clientId: null,
      jobId: accepted.jobId,
      operationId: null,
      item: null,
      since: null,
      until: null,
      kinds: ['item_changed'] as const,
      limit: 2,
    };
    const first = mustSucceed(
      await harness.surface.queryActivity(
        owner.client,
        { ...baseQuery, kinds: [...baseQuery.kinds], cursor: null },
        harness.ctx,
      ),
    );
    assert.equal(first.items.length, 2);
    assert.ok(first.nextCursor);

    const second = mustSucceed(
      await harness.surface.queryActivity(
        owner.client,
        { ...baseQuery, kinds: [...baseQuery.kinds], cursor: first.nextCursor },
        harness.ctx,
      ),
    );
    assert.equal(second.items.length, 1);
    assert.equal(second.nextCursor, null);
    assert.equal(
      new Set([...first.items, ...second.items].map((event) => event.auditId)).size,
      3,
    );

    const otherEvents = mustSucceed(
      await harness.surface.queryActivity(
        other.client,
        { ...baseQuery, kinds: [...baseQuery.kinds], cursor: null },
        harness.ctx,
      ),
    );
    assert.equal(otherEvents.items.length, 0, '不得看到其他客户端的事件');
  });

  it('get_changes 按游标分页', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({
        entries: [
          libraryEntry({ itemKey: 'BIB00001' }),
          libraryEntry({ itemKey: 'BIB00002' }),
          libraryEntry({ itemKey: 'BIB00003' }),
        ],
      }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({
          requestId: 'req-page-2',
          items: [
            { libraryId: 1, itemKey: 'BIB00001' },
            { libraryId: 1, itemKey: 'BIB00002' },
            { libraryId: 1, itemKey: 'BIB00003' },
          ],
        }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();

    const query = {
      clientId: null,
      jobId: accepted.jobId,
      operationId: null,
      item: null,
      since: null,
      until: null,
      kinds: ['item_changed' as const],
      limit: 1,
      cursor: null,
    };
    const first = mustSucceed(await harness.surface.getChanges(client, { ...query, kinds: ['item_changed'] }, harness.ctx));
    assert.equal(first.items.length, 1);
    assert.ok(first.nextCursor);
    const second = mustSucceed(
      await harness.surface.getChanges(client, { ...query, kinds: ['item_changed'], cursor: first.nextCursor }, harness.ctx),
    );
    assert.equal(second.items.length, 1);
    assert.notEqual(first.items[0]?.operationId, second.items[0]?.operationId);
  });

  it('按操作编号筛选得到单条记录', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-page-3' }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();
    const changes = mustSucceed(
      await harness.surface.getChanges(
        client,
        {
          clientId: null,
          jobId: accepted.jobId,
          operationId: null,
          item: null,
          since: null,
          until: null,
          kinds: ['item_changed'],
          cursor: null,
          limit: 10,
        },
        harness.ctx,
      ),
    );
    const operation = changes.items[0];
    assert.ok(operation);
    const events = mustSucceed(
      await harness.surface.queryActivity(
        client,
        {
          clientId: null,
          jobId: null,
          operationId: operation.operationId,
          item: null,
          since: null,
          until: null,
          kinds: ['item_changed'],
          cursor: null,
          limit: 10,
        },
        harness.ctx,
      ),
    );
    assert.equal(events.items.length, 1);
    assert.equal(events.items[0]?.operationId, operation.operationId);
  });
});
