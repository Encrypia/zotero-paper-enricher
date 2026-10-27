import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockJobContext, FIXTURE_TIME } from '../../../src/contracts/mocks/index.js';
import type { StorageExport, StoredAbstract, StoredMetricSet } from '../../../src/contracts/storage.js';
import { createMemoryStorageBackend } from '../../../src/modules/storage/backend.js';
import { createJobLedger } from '../../../src/modules/storage/jobs.js';
import { jobFixture, metricFixture, metricSet, setup } from './helpers.js';

describe('迁移', () => {
  it('0.9.0 的摘要字符串升级为 StoredAbstract，并记录迁移 id', async () => {
    const backend = createMemoryStorageBackend({
      schemaVersion: '0.9.0',
      records: [
        {
          kind: 'abstract',
          key: '1/ITEM0001',
          schemaVersion: '0.9.0',
          payload: '旧版摘要字符串',
          updatedAt: FIXTURE_TIME,
        },
      ],
    });
    const { storage, ctx } = setup({ backend });

    const report = await storage.migrate(ctx);
    assert.equal(report.status, 'success');
    assert.deepEqual(report.value?.applied, ['storage-0.9.0-to-1.0.0']);
    assert.equal(report.value?.fromVersion, '0.9.0');
    assert.equal(report.value?.toVersion, '1.0.0');

    const stored = await backend.getRecord('abstract', '1/ITEM0001');
    const payload = stored?.payload as StoredAbstract;
    assert.equal(payload.text, '旧版摘要字符串');
    assert.equal(payload.provenance, null);
    assert.equal(stored?.schemaVersion, '1.0.0');

    const again = await storage.migrate(ctx);
    assert.deepEqual(again.value?.applied, []);
    assert.deepEqual(again.value?.skipped, ['已是最新版本']);
  });

  it('已是最新版本时不重复迁移', async () => {
    const { storage, ctx } = setup();
    const report = await storage.migrate(ctx);
    assert.equal(report.value?.applied.length, 0);
    assert.deepEqual(report.value?.skipped, ['已是最新版本']);
  });
});

describe('JSON 导出与导入', () => {
  it('导出包含记录与 append-only 历史，导入跳过历史', async () => {
    const source = setup();
    await source.storage.writeMetrics(metricSet('issn:0378-5955'), source.ctx);
    const exported = await source.storage.exportJson(source.ctx);
    assert.equal(exported.status, 'success');
    assert.ok(exported.value?.records.some((record) => record.kind === 'metrics' && record.key === 'issn:0378-5955'));
    assert.ok(exported.value?.records.some((record) => record.kind === 'history'));

    const target = setup({ backend: createMemoryStorageBackend() });
    const report = await target.storage.importJson(exported.value as StorageExport, target.ctx);
    assert.equal(report.status, 'success');
    assert.ok(report.value?.applied.some((entry) => entry.startsWith('metrics:')));
    assert.ok(report.value?.skipped.some((entry) => entry.startsWith('history:')));
    assert.equal(report.value?.fromVersion, '1.0.0');
    assert.equal(report.value?.toVersion, '1.0.0');

    const stored = await target.backend.getRecord('metrics', 'issn:0378-5955');
    assert.ok(stored);
  });

  it('导入 0.9.0 数据时升级记录载荷', async () => {
    const target = setup({ backend: createMemoryStorageBackend() });
    const legacy: StorageExport = {
      schemaVersion: '0.9.0',
      exportedAt: FIXTURE_TIME,
      records: [{ kind: 'abstract', key: '1/ITEM0001', payload: '旧摘要' }],
    };
    const report = await target.storage.importJson(legacy, target.ctx);
    assert.equal(report.status, 'success');
    assert.equal(report.value?.fromVersion, '0.9.0');
    const stored = await target.backend.getRecord('abstract', '1/ITEM0001');
    assert.equal((stored?.payload as StoredAbstract).text, '旧摘要');
  });

  it('导入时保持 null 与 0 的区别', async () => {
    const source = setup();
    await source.storage.writeMetrics(
      metricSet('issn:0378-5955', [
        metricFixture({ value: null, quartile: null, subject: 'Unknown value' }),
        metricFixture({ value: 0, quartile: null, subject: 'Known zero' }),
      ]),
      source.ctx,
    );
    const exported = await source.storage.exportJson(source.ctx);
    const target = setup({ backend: createMemoryStorageBackend() });
    await target.storage.importJson(exported.value as StorageExport, target.ctx);

    const stored = await target.backend.getRecord('metrics', 'issn:0378-5955');
    const payload = stored?.payload as StoredMetricSet;
    assert.equal(payload.metrics[0]?.value, null);
    assert.equal(payload.metrics[1]?.value, 0);
  });

  it('格式无效时返回 failed', async () => {
    const { storage, ctx } = setup();
    const invalid = { schemaVersion: 1, records: 'nope' } as unknown as StorageExport;
    const report = await storage.importJson(invalid, ctx);
    assert.equal(report.status, 'failed');
    assert.match(report.error?.message ?? '', /格式无效/);
  });

  it('未知记录类型跳过而不写入', async () => {
    const { storage, ctx } = setup();
    const payload = {
      schemaVersion: '1.0.0',
      exportedAt: FIXTURE_TIME,
      records: [{ kind: 'mystery', key: 'x', payload: 1 }],
    } as unknown as StorageExport;
    const report = await storage.importJson(payload, ctx);
    assert.equal(report.status, 'success');
    assert.deepEqual(report.value?.applied, []);
    assert.equal(report.value?.skipped.length, 1);
  });
});

describe('任务幂等台账', () => {
  it('首次接受、未完成去重、内容冲突、完成后重放', async () => {
    const { backend } = setup({ backend: createMemoryStorageBackend() });
    const ledger = createJobLedger(backend);
    const ctx = createMockJobContext();
    const job = jobFixture();

    const first = await ledger.enqueue(job, 'fingerprint-1', ctx);
    assert.equal(first.kind, 'accepted');
    assert.equal(first.job.id, job.id);

    const duplicate = await ledger.enqueue(job, 'fingerprint-1', ctx);
    assert.equal(duplicate.kind, 'duplicate');
    assert.match(duplicate.reason ?? '', /未结束/);

    const conflict = await ledger.enqueue({ ...job, id: 'job-other' }, 'fingerprint-2', ctx);
    assert.equal(conflict.kind, 'conflict');

    await ledger.update({ ...job, status: 'success', finishedAt: FIXTURE_TIME }, 'fingerprint-1', ctx);
    const replay = await ledger.enqueue(job, 'fingerprint-1', ctx);
    assert.equal(replay.kind, 'replay');
    assert.equal((await ledger.find(job.idempotencyKey))?.status, 'success');
    assert.equal((await ledger.list()).length, 1);
  });

  it('相同幂等键不能用不同指纹覆盖', async () => {
    const { backend } = setup({ backend: createMemoryStorageBackend() });
    const ledger = createJobLedger(backend);
    const ctx = createMockJobContext();
    const job = jobFixture();
    await ledger.enqueue(job, 'fingerprint-1', ctx);
    await assert.rejects(() => ledger.update(job, 'fingerprint-2', ctx), /内容不同/);
  });
});
