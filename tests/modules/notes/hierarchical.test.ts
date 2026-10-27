import assert from 'node:assert/strict';
import test from 'node:test';
import type { AiStructuredRequest, AiStructuredResponse } from '../../../src/contracts/ai.js';
import { succeeded, failed, cancelled } from '../../../src/contracts/results.js';
import { createProviderError } from '../../../src/contracts/errors.js';
import { fixtureProvenance } from '../../../src/contracts/mocks/fixtures.js';
import { packNoteMaterials } from '../../../src/modules/notes/hierarchical.js';
import { createHarness, fulltextMaterial, rawNote } from './helpers.js';

function largeMaterial() {
  const base = fulltextMaterial();
  return fulltextMaterial({ locatedText: { ...base.locatedText!,
    fragments: Array.from({ length: 36 }, (_, index) => ({ fragmentId: `source-${index}`, text: '研究问题与实验方法。研究结果有效。'.repeat(200) + (index === 35 ? 'FULL_PDF_END' : ''), locator: { kind: 'fragment' as const, page: null, section: null, fragmentId: `source-${index}`, field: null, charStart: null, charEnd: null } })),
    characterCount: 130000, pageCount: 100,
  } });
}

function setup() {
  const harness = createHarness({ contextLimitTokens: 4096, maxInputCharacters: 2400, maxOutputTokens: 512 });
  const calls: AiStructuredRequest[] = [];
  harness.ai.service.generateStructured = async <T>(request: AiStructuredRequest) => {
    calls.push(request);
    const value = rawNote({ oneLine: '研究结果有效', problem: '研究问题', keyFindings: ['研究结果有效'], authorClaims: [], aiInterpretation: [], unknownFields: [], evidenceRefs: [...new Set(request.materials.map(material => material.materialId))] });
    return succeeded<AiStructuredResponse<T>>({ value: value as T, usage: { inputTokens: 10, outputTokens: 20, estimatedCost: null, currency: null }, model: 'mock', promptVersion: 'mock', generatedAt: harness.ctx.now(), cached: false }, fixtureProvenance());
  };
  return { harness, calls };
}

test('完整长文：全部段落逐段总结并分层合并，只保存最终整篇结果', async () => {
  const { harness, calls } = setup();
  const material = largeMaterial();
  const result = await harness.service.buildNote(material, harness.ctx, { useFulltext: true });
  assert.equal(result.status, 'success', result.error?.message ?? result.note ?? '');
  assert.ok(calls.filter(call => call.schemaName === 'note_segment').length > 30);
  assert.ok(calls.some(call => call.schemaName === 'note_merge'));
  assert.ok(calls.filter(call => call.schemaName === 'note_segment').some(call => call.materials.some(value => value.text.includes('FULL_PDF_END'))));
  assert.ok(calls.every(call => call.materials.reduce((sum, value) => sum + value.text.length, 0) <= 2400));
  assert.ok(calls.every(call => Boolean(call.confirmation?.previewId)));
  assert.equal(harness.storage.noteWrites.length, 1);
  assert.equal(result.value?.coverage, 'fulltext');
  assert.equal(result.value?.materialHash, material.materialHash);
  assert.equal(result.value?.model, 'mock');
  assert.equal(result.value?.abstractOnly, false);
  assert.equal(result.value?.oneLine, '研究结果有效');
});

test('分段无截断：单个超大文本块也完整拆分，不丢失末尾或 Unicode 字符', () => {
  const text = '完整原文😀。'.repeat(1000) + 'FINAL_END';
  const groups = packNoteMaterials([{ materialId: 'original', kind: 'fulltext', text }], { contextLimitTokens: 2500, maxOutputTokens: 512, maxInputCharacters: 800 });
  assert.ok(groups.length > 1);
  assert.equal(groups.flat().map(material => material.text).join(''), text);
  assert.ok(groups.flat().every(material => material.materialId === 'original'));
});

test('任何一段失败时不写入不完整整篇总结', async () => {
  const { harness, calls } = setup();
  const generate = harness.ai.service.generateStructured;
  harness.ai.service.generateStructured = async (request, ctx) => calls.length === 1
    ? failed(createProviderError({ provider: 'mock', message: '模拟分段失败' })) : generate(request, ctx);
  const result = await harness.service.buildNote(largeMaterial(), harness.ctx, { useFulltext: true });
  assert.equal(result.status, 'failed');
  assert.equal(harness.storage.noteWrites.length, 0);
  assert.equal(calls.length, 1);
});

test('分段取消后不再请求后续段落或合并，不保存中间结果', async () => {
  const { harness, calls } = setup();
  const controller = new AbortController();
  harness.ctx.signal = controller.signal;
  harness.ai.service.generateStructured = async request => {
    calls.push(request); controller.abort(); return cancelled();
  };
  const result = await harness.service.buildNote(largeMaterial(), harness.ctx, { useFulltext: true });
  assert.equal(result.status, 'cancelled');
  assert.equal(calls.length, 1);
  assert.equal(harness.storage.noteWrites.length, 0);
});

test('伪造分段证据不能成为整篇总结的来源', async () => {
  const { harness } = setup();
  harness.ai.service.generateStructured = async <T>() => succeeded<AiStructuredResponse<T>>({ value: rawNote({ evidenceRefs: ['invented-source'] }) as T,
    usage: { inputTokens: 1, outputTokens: 1, estimatedCost: null, currency: null }, model: 'mock', promptVersion: 'mock', generatedAt: harness.ctx.now(), cached: false }, fixtureProvenance());
  const result = await harness.service.buildNote(largeMaterial(), harness.ctx, { useFulltext: true });
  assert.equal(result.status, 'failed');
  assert.equal(harness.storage.noteWrites.length, 0);
});
