import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SELECTION_SNAPSHOT_TTL_MS } from '../../src/contracts/agent.js';
import { AgentRequestError } from '../../src/agent/errors.js';
import { createSelectionSnapshotStore } from '../../src/agent/selection.js';
import {
  createClock,
  createFakeEnrichment,
  createFakeLibrary,
  createHarness,
  libraryEntry,
  mustSucceed,
} from './fakes.js';

describe('选择快照', () => {
  it('只保留文献条目，并统计被忽略的数量', async () => {
    const library = createFakeLibrary({
      entries: [
        libraryEntry({ itemKey: 'BIB00001' }),
        libraryEntry({ itemKey: 'NOTE0001', itemType: 'note' }),
        libraryEntry({ itemKey: 'ATT00001', itemType: 'attachment', parentItemKey: 'BIB00001' }),
        libraryEntry({ itemKey: 'WEB00001', itemType: 'webpage' }),
        libraryEntry({ itemKey: 'DEL00001', deleted: true }),
        libraryEntry({ itemKey: 'FEED0001', feed: true }),
        libraryEntry({ itemKey: 'PH000001', placeholder: true }),
        libraryEntry({ itemKey: 'BIB00002' }),
        libraryEntry({ itemKey: 'BIB00002' }),
        libraryEntry({ itemKey: 'OTHER001', libraryId: 2 }),
      ],
    });
    const harness = await createHarness({ library });
    const { client } = await harness.pair();

    const snapshot = mustSucceed(await harness.surface.getSelection(client, null, harness.ctx));
    assert.deepEqual(
      snapshot.items.map((item) => item.itemKey),
      ['BIB00001', 'BIB00002'],
    );
    assert.equal(snapshot.ignoredCount, 7);
    assert.equal(snapshot.libraryId, 1);
    assert.equal(snapshot.instanceId, 'instance-test-1');
    assert.equal(snapshot.selectionVersion, 'selection-v1');
    assert.ok(snapshot.expiresAt > snapshot.createdAt);
  });

  it('不把子附件提升为父条目', async () => {
    const library = createFakeLibrary({
      entries: [
        libraryEntry({ itemKey: 'ATT00001', itemType: 'attachment', parentItemKey: 'BIB00001' }),
        libraryEntry({ itemKey: 'NOTE0001', itemType: 'note', parentItemKey: 'BIB00001' }),
      ],
    });
    const harness = await createHarness({ library });
    const { client } = await harness.pair();

    const snapshot = mustSucceed(await harness.surface.getSelection(client, null, harness.ctx));
    assert.deepEqual(snapshot.items, []);
    assert.equal(snapshot.ignoredCount, 2);
  });

  it('读取既有快照不会重读当前选择', async () => {
    const library = createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] });
    const harness = await createHarness({ library });
    const { client } = await harness.pair();

    const snapshot = mustSucceed(await harness.surface.getSelection(client, null, harness.ctx));
    assert.equal(library.selectionCalls, 1);

    const again = mustSucceed(await harness.surface.getSelection(client, snapshot.snapshotId, harness.ctx));
    assert.equal(again.snapshotId, snapshot.snapshotId);
    assert.equal(library.selectionCalls, 1, '读取既有快照不得重新读取选择');
  });

  it('过期快照返回 not_found 并说明原因，不静默重新读取选择', async () => {
    const library = createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] });
    const clock = createClock();
    const harness = await createHarness({ library, clock });
    const { client } = await harness.pair();

    const snapshot = mustSucceed(await harness.surface.getSelection(client, null, harness.ctx));
    clock.advance(SELECTION_SNAPSHOT_TTL_MS + 1);

    const expired = await harness.surface.getSelection(client, snapshot.snapshotId, harness.ctx);
    assert.equal(expired.status, 'not_found');
    assert.match(expired.note ?? '', /过期/);
    assert.equal(library.selectionCalls, 1);
  });

  it('未知快照返回 not_found', async () => {
    const harness = await createHarness({ library: createFakeLibrary() });
    const { client } = await harness.pair();
    const missing = await harness.surface.getSelection(client, 'snap-does-not-exist', harness.ctx);
    assert.equal(missing.status, 'not_found');
  });

  it('用过期快照提交补缺会被拒绝（结构化 not_found）', async () => {
    const enrichment = createFakeEnrichment();
    const clock = createClock();
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry()] }),
      enrichment,
      clock,
    });
    const { client } = await harness.pair();
    const snapshot = mustSucceed(await harness.surface.getSelection(client, null, harness.ctx));
    clock.advance(SELECTION_SNAPSHOT_TTL_MS + 1);

    await assert.rejects(
      () =>
        harness.surface.startEnrichment(
          client,
          {
            requestId: 'req-expired-1',
            snapshotId: snapshot.snapshotId,
            items: null,
            fields: ['abstract'],
            strategy: 'fill_missing',
            dryRun: false,
          },
          harness.ctx,
        ),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'not_found');
        return true;
      },
    );
    assert.equal(enrichment.calls.length, 0);
  });

  it('快照存储自身按实例创建并支持过期判定', () => {
    const clock = createClock();
    const store = createSelectionSnapshotStore({
      instanceId: 'instance-a',
      now: () => clock.now(),
      ttlMs: 1000,
    });
    const snapshot = store.create({
      libraryId: 1,
      items: [{ libraryId: 1, itemKey: 'AAAA1111' }],
      ignoredCount: 0,
      selectionVersion: 'v1',
    });
    assert.equal(snapshot.instanceId, 'instance-a');
    assert.equal(store.get(snapshot.snapshotId).status, 'ok');
    clock.advance(1001);
    assert.equal(store.get(snapshot.snapshotId).status, 'expired');
  });
});
