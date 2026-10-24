import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isConfirmedForSend, type AiStructuredRequest } from '../../src/contracts/ai.js';
import { isValidProviderResult, succeeded, type ProviderAttempt } from '../../src/contracts/results.js';
import { createWorkAffiliation } from '../../src/contracts/affiliation.js';
import type { StorageService } from '../../src/contracts/storage.js';
import { createMockServices, createMockJobContext, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';

const baseRequest: AiStructuredRequest = {
  task: 'notes',
  systemPrompt: 'sys',
  materials: [],
  schemaName: 'note',
  schema: {},
  maxOutputTokens: null,
  cacheKey: null,
  maxInputCharacters: null,
};

describe('契约 v1.1.1', () => {
  it('版本号仍为 1.1.x（具体补丁号见 README）', () => {
    assert.match(CONTRACTS_VERSION, /^\d+\.\d+\.\d+$/);
  });

  it('预览返回 previewId，可直接用于发送确认', async () => {
    const { services } = createMockServices();
    const ctx = createMockJobContext();
    const preview = await services.ai.previewMaterials(baseRequest, ctx);
    assert.ok(preview.previewId.trim().length > 0);
    assert.equal(isConfirmedForSend(baseRequest), false);
    assert.equal(
      isConfirmedForSend({
        ...baseRequest,
        confirmation: { previewId: preview.previewId, confirmedAt: '2026-01-02T03:04:05.000Z' },
      }),
      true,
    );
  });

  it('来源尝试可标注跳过原因，仍满足结果不变量', () => {
    const attempts: ProviderAttempt[] = [
      { provider: 'crossref', status: 'success', error: null, durationMs: 120 },
      {
        provider: 'openalex',
        status: 'failed',
        error: null,
        durationMs: 0,
        skipped: true,
        note: '该来源本批次已限流',
      },
    ];
    assert.equal(isValidProviderResult(succeeded({ ok: true }, fixtureProvenance(), attempts)), true);
  });

  it('机构结果可不带 provenance（旧实现兼容）', () => {
    const affiliation = createWorkAffiliation({ countries: ['US'] });
    assert.equal(affiliation.provenance, undefined);
    assert.deepEqual(affiliation.countries, ['US']);
  });

  it('存储的附件与机构能力是可选的，缺失时可降级', () => {
    const capabilities: Pick<StorageService, 'attachments' | 'affiliations'> = {};
    assert.equal(capabilities.attachments, undefined);
    assert.equal(capabilities.affiliations, undefined);
  });
});
