import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AgentRequestError } from '../../src/agent/errors.js';
import { invokeAgentTool } from '../../src/agent/tools.js';
import type { AgentClientIdentity } from '../../src/contracts/agent.js';
import { createFakeEnrichment, createFakeLibrary, createHarness, libraryEntry } from './fakes.js';

function expectInvalid(error: unknown): boolean {
  assert.ok(error instanceof AgentRequestError, `应为 AgentRequestError，实际 ${String(error)}`);
  assert.equal(error.agentError.code, 'invalid_request', error.agentError.message);
  return true;
}

describe('输入校验', () => {
  async function setup(): Promise<{
    client: AgentClientIdentity;
    invoke(name: string, params: unknown): Promise<unknown>;
  }> {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    return {
      client,
      invoke: (name, params) =>
        invokeAgentTool(
          {
            surface: harness.surface,
            client,
            limits: harness.runtime.config.limits,
            jobContext: harness.ctx,
          },
          name,
          params,
        ),
    };
  }

  it('requestId 缺失或含非法字符被拒绝', async () => {
    const { invoke } = await setup();
    await assert.rejects(
      () =>
        invoke('start_enrichment', {
          fields: ['abstract'],
          items: [{ libraryId: 1, itemKey: 'BIB00001' }],
        }),
      expectInvalid,
    );
    await assert.rejects(
      () =>
        invoke('start_enrichment', {
          requestId: 'req with space',
          fields: ['abstract'],
          items: [{ libraryId: 1, itemKey: 'BIB00001' }],
        }),
      expectInvalid,
    );
    await assert.rejects(
      () =>
        invoke('start_enrichment', {
          requestId: 'x'.repeat(200),
          fields: ['abstract'],
          items: [{ libraryId: 1, itemKey: 'BIB00001' }],
        }),
      expectInvalid,
    );
  });

  it('fields 只允许 abstract / fulltext，且不能为空', async () => {
    const { invoke } = await setup();
    await assert.rejects(
      () => invoke('start_enrichment', { requestId: 'req-1', fields: [] }),
      expectInvalid,
    );
    await assert.rejects(
      () => invoke('start_enrichment', { requestId: 'req-1', fields: ['title'] }),
      expectInvalid,
    );
  });

  it('strategy 只允许 fill_missing（不能请求覆盖）', async () => {
    const { invoke } = await setup();
    await assert.rejects(
      () =>
        invoke('start_enrichment', {
          requestId: 'req-1',
          fields: ['abstract'],
          strategy: 'overwrite',
          items: [{ libraryId: 1, itemKey: 'BIB00001' }],
        }),
      expectInvalid,
    );
  });

  it('snapshotId 与 items 必须二选一', async () => {
    const { invoke } = await setup();
    await assert.rejects(
      () => invoke('start_enrichment', { requestId: 'req-1', fields: ['abstract'] }),
      expectInvalid,
    );
    await assert.rejects(
      () =>
        invoke('start_enrichment', {
          requestId: 'req-1',
          fields: ['abstract'],
          snapshotId: 'snap-1',
          items: [{ libraryId: 1, itemKey: 'BIB00001' }],
        }),
      expectInvalid,
    );
  });

  it('拒绝数值 itemID，只接受 libraryId + itemKey', async () => {
    const { invoke } = await setup();
    await assert.rejects(
      () => invoke('get_items', { items: [{ libraryId: 1, itemID: 42 }] }),
      (error: unknown) => {
        assert.ok(error instanceof AgentRequestError);
        assert.equal(error.agentError.code, 'invalid_request');
        assert.match(error.agentError.message, /itemID/);
        return true;
      },
    );
    await assert.rejects(
      () => invoke('get_items', { items: [{ libraryId: 0, itemKey: 'BIB00001' }] }),
      expectInvalid,
    );
    await assert.rejects(
      () => invoke('get_items', { items: [{ libraryId: 1, itemKey: 'BAD-KEY!' }] }),
      expectInvalid,
    );
  });

  it('条目数量上限被显式拒绝（不静默截断）', async () => {
    const { invoke } = await setup();
    const tooMany = Array.from({ length: 101 }, (_, index) => ({
      libraryId: 1,
      itemKey: `KEY${String(index).padStart(5, '0')}`,
    }));
    await assert.rejects(() => invoke('get_items', { items: tooMany }), expectInvalid);

    const tooManyEnrich = Array.from({ length: 201 }, (_, index) => ({
      libraryId: 1,
      itemKey: `KEY${String(index).padStart(5, '0')}`,
    }));
    await assert.rejects(
      () =>
        invoke('start_enrichment', {
          requestId: 'req-many',
          fields: ['abstract'],
          items: tooManyEnrich,
        }),
      expectInvalid,
    );
  });

  it('missingField 与 collection 参数受白名单约束', async () => {
    const { invoke } = await setup();
    await assert.rejects(
      () => invoke('search_items', { missingField: 'citationCount' }),
      expectInvalid,
    );
    await assert.rejects(
      () => invoke('search_items', { collection: { libraryId: 1, collectionKey: 'bad key' } }),
      expectInvalid,
    );
    const ok = await invoke('search_items', { missingField: 'abstract', limit: 5 });
    assert.ok(ok);
  });

  it('审计查询时间必须是带时间的 ISO 8601', async () => {
    const { invoke } = await setup();
    await assert.rejects(() => invoke('query_activity', { since: '2026' }), expectInvalid);
    await assert.rejects(() => invoke('query_activity', { until: '2026-13-01T00:00:00Z' }), expectInvalid);
    await assert.rejects(() => invoke('query_activity', { kinds: ['not_a_kind'] }), expectInvalid);
    const ok = await invoke('query_activity', { since: '2026-01-01T00:00:00Z' });
    assert.ok(ok);
  });

  it('游标被篡改或用于其它筛选条件时拒绝', async () => {
    const { invoke } = await setup();
    await assert.rejects(
      () => invoke('search_items', { text: '示例', cursor: 'v1.deadbeef.10' }),
      expectInvalid,
    );
    await assert.rejects(
      () => invoke('search_items', { text: '示例', cursor: 'not-a-cursor' }),
      expectInvalid,
    );
    const first = (await invoke('search_items', { text: '示例', limit: 1 })) as {
      value: { nextCursor: string | null };
    };
    const cursor = first.value.nextCursor;
    if (cursor) {
      await assert.rejects(
        () => invoke('search_items', { text: '别的关键词', cursor }),
        expectInvalid,
      );
    }
  });

  it('未知工具与空参数被拒绝', async () => {
    const { invoke } = await setup();
    await assert.rejects(() => invoke('delete_items', {}), expectInvalid);
    await assert.rejects(() => invoke('get_job', {}), expectInvalid);
  });
});
