import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createNullLogger } from '../../src/contracts/logging.js';
import { createAuditRecorder } from '../../src/agent/activity.js';
import { redactAuditDetails } from '../../src/agent/redact.js';
import { createFakeEnrichment, createFakeLibrary, createHarness, libraryEntry, mustSucceed } from './fakes.js';
import { startRequest } from './request-helpers.js';
import { createMemoryActivityStore } from './fakes.js';

describe('日志与审计脱敏', () => {
  it('审计 details 丢弃正文、保留字符数', () => {
    const details = redactAuditDetails({
      text: 'x'.repeat(500),
      abstract: '一段摘要正文',
      apiKey: 'sk-abcdefghijklmnop',
      fields: ['abstract'],
      missing: { abstract: true },
    });
    assert.ok(details);
    assert.equal(details.textOmitted, true);
    assert.equal(details.textCharacters, 500);
    assert.equal(details.abstractOmitted, true);
    assert.equal(details.abstractCharacters, 6);
    assert.deepEqual(details.fields, ['abstract']);
    assert.deepEqual(details.missing, { abstract: true });
    assert.ok(!JSON.stringify(details).includes('一段摘要正文'));
    assert.ok(!JSON.stringify(details).includes('abcdefghijklmnop'));
  });

  it('审计记录的 summary 也会脱敏', async () => {
    const store = createMemoryActivityStore();
    const recorder = createAuditRecorder({
      store,
      instanceId: 'instance-test-1',
      logger: createNullLogger(),
      now: () => '2026-01-02T03:04:05.000Z',
    });
    await recorder.record({
      actor: 'agent',
      clientId: 'client-1',
      requestId: 'req-1',
      jobId: 'job-1',
      operationId: null,
      kind: 'request_rejected',
      libraryId: null,
      itemKey: null,
      summary: '使用 token=supersecret12345 的请求被拒绝',
      details: { credential: 'value-that-must-not-appear' },
    });
    const stored = store.events[0];
    assert.ok(stored);
    assert.ok(!stored.summary.includes('supersecret12345'));
    assert.ok(stored.summary.includes('[REDACTED]'));
    assert.ok(!JSON.stringify(stored.details).includes('value-that-must-not-appear'));
  });

  it('真实补缺流程的审计与变更记录只含哈希，不含摘要正文', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-redact-1' }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();

    const store = harness.activity as unknown as {
      events: unknown[];
      operations: { newValueHash: string; operationId: string; field: string }[];
    };
    const serialized = JSON.stringify(store.events);
    assert.ok(!serialized.includes('测试摘要正文'), '审计事件不得包含摘要正文');
    assert.ok(!serialized.includes('sk-'), '审计事件不得包含密钥样式文本');

    const operation = store.operations[0];
    assert.ok(operation);
    assert.equal(operation.field, 'abstract');
    assert.match(operation.newValueHash, /^[0-9a-f]{16,}$/);
    assert.equal(
      Object.keys(operation).includes('newValue' as never),
      false,
      '变更记录只能保存哈希，不能保存原文',
    );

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
    assert.equal(changes.items.length, 1);
    assert.equal(changes.items[0]?.previousValueHash, null);
    assert.match(changes.items[0]?.newValueHash ?? '', /^[0-9a-f]{16,}$/);
  });

  it('普通日志不记录凭据或全文', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry({ itemKey: 'BIB00001' })] }),
      enrichment: createFakeEnrichment(),
    });
    const { client, token } = await harness.pair();
    const accepted = mustSucceed(
      await harness.surface.startEnrichment(
        client,
        startRequest({ requestId: 'req-redact-2' }),
        harness.ctx,
      ),
    );
    await harness.runtime.whenIdle();
    assert.ok(accepted.jobId);
    assert.ok(token);
    // 断言能力面没有把凭据写进任务或审计载荷。
    const events = JSON.stringify((harness.activity as unknown as { events: unknown[] }).events);
    assert.ok(!events.includes(token));
    const records = JSON.stringify([
      ...((harness.jobs as unknown as { records: Map<string, unknown> }).records.values()),
    ]);
    assert.ok(!records.includes(token));
  });
});
