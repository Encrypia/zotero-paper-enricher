import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createFakeEnrichment,
  createFakeLibrary,
  createHarness,
  jobItem,
  libraryEntry,
  mustSucceed,
} from './fakes.js';
import { startRequest } from './request-helpers.js';

describe('dryRun（只算范围）', () => {
  it('不发请求、不写入，返回范围与跳过数', async () => {
    const enrichment = createFakeEnrichment();
    const harness = await createHarness({
      library: createFakeLibrary({
        entries: [
          libraryEntry({ itemKey: 'BIB00001' }),
          libraryEntry({ itemKey: 'BIB00002', missing: { abstract: false, fulltext: true } }),
        ],
      }),
      enrichment,
    });
    const { client } = await harness.pair();
    const activity = harness.activity as unknown as {
      events: { kind: string; jobId: string | null; details: unknown }[];
      operations: unknown[];
    };

    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({
          requestId: 'req-dry-1',
          dryRun: true,
          items: [
            { libraryId: 1, itemKey: 'BIB00001' },
            { libraryId: 1, itemKey: 'BIB00002' },
          ],
        }),
        harness.ctx,
      ),
    );
    assert.equal(accepted.dryRun, true);
    assert.equal(accepted.itemCount, 2);
    assert.equal(accepted.skippedCount, 1);
    assert.equal(enrichment.calls.length, 0, 'dryRun 不得发起补缺请求');
    assert.equal(activity.operations.length, 0, 'dryRun 不得写入任何变更');

    const view = mustSucceed(await harness.surface.getJob(client, accepted.jobId, harness.ctx));
    assert.equal(view.status, 'success');
    const record = await harness.jobs.get(accepted.jobId);
    assert.ok(record);
    assert.match(jobItem(record, 'BIB00001').note ?? '', /dryRun/);
    assert.match(jobItem(record, 'BIB00002').note ?? '', /已有对应字段/);
    assert.equal(activity.events.filter((event) => event.kind === 'item_changed').length, 0);
    const acceptedEvents = activity.events.filter(
      (event) =>
        event.kind === 'request_accepted' &&
        event.jobId === accepted.jobId &&
        (event.details as { tool?: string } | null)?.tool === 'start_enrichment',
    );
    assert.equal(acceptedEvents.length, 1);
  });

  it('对快照 dryRun 只使用快照内的条目', async () => {
    const enrichment = createFakeEnrichment();
    const harness = await createHarness({
      library: createFakeLibrary({
        entries: [libraryEntry({ itemKey: 'BIB00001' }), libraryEntry({ itemKey: 'BIB00002' })],
      }),
      enrichment,
    });
    const { client } = await harness.pair();
    const snapshot = mustSucceed(await harness.surface.getSelection(client, null, harness.ctx));
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({
          requestId: 'req-dry-2',
          snapshotId: snapshot.snapshotId,
          items: null,
          dryRun: true,
        }),
        harness.ctx,
      ),
    );
    assert.equal(accepted.itemCount, snapshot.items.length);
    assert.equal(enrichment.calls.length, 0);
  });
});
