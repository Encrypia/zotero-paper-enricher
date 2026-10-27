import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fragmentLocator } from '../../src/contracts/evidence.js';
import type { AgentContentReader } from '../../src/contracts/agent.js';
import { succeeded, failed, notFound, partial } from '../../src/contracts/results.js';
import { createProviderError } from '../../src/contracts/errors.js';
import { createHarness, createFakeLibrary, createFakeEnrichment, libraryEntry, testProvenance } from './fakes.js';
import { createRpcHarness } from './transport-helpers.js';

const ref = { libraryId: 1, itemKey: 'BIB00001' };
const query = { maxPages: 5, startFragment: 0, maxFragments: 2, maxCharacters: 12 };
function content(): AgentContentReader {
  return {
    readNote: async () => null,
    readKeywords: async () => null,
    readAbstract: async () => succeeded({ text: 'Existing abstract', provenance: null, schemaVersion: '1.0.0' }, testProvenance()),
    readText: async () => succeeded({ fragments: ['first', 'second', 'third'].map((text, i) => ({ text, fragmentId: `f${i}`, locator: fragmentLocator(`f${i}`) })), characterCount: 16, pageCount: 3, ocrRequired: false, provenance: testProvenance() }, testProvenance()),
  };
}
async function setup(reader = content(), entry = libraryEntry({ itemKey: ref.itemKey })) {
  const h = await createHarness({ library: createFakeLibrary({ entries: [entry] }), enrichment: createFakeEnrichment(), content: reader });
  const { client } = await h.pair();
  return { h, client };
}

test('材料读取：现有摘要及来源保持，审计不含摘要', async () => {
  const { h, client } = await setup();
  const result = await h.surface.getAbstract(client, ref, 20000, h.ctx);
  assert.equal(result.status, 'success');
  assert.equal(result.value?.text, 'Existing abstract');
  assert.equal(result.value?.provenance, null);
  const events = await h.activity.queryEvents({ clientId: client.clientId, jobId: null, operationId: null, item: null, since: null, until: null, kinds: [], cursor: null, limit: 200 });
  assert.ok(!JSON.stringify(events).includes('Existing abstract'));
  assert.equal((await h.jobs.list()).length, 0);
});
test('材料读取：摘要响应有字符上限与明确 partial', async () => {
  const { h, client } = await setup();
  const r = await h.surface.getAbstract(client, ref, 5, h.ctx);
  assert.equal(r.status, 'partial');
  assert.equal(r.value?.text, 'Exist');
  assert.equal(r.value?.totalCharacters, 17);
  assert.equal(r.value?.truncated, true);
});
test('材料读取：空摘要不生成内容', async () => {
  const reader = content();
  reader.readAbstract = async () => succeeded({ text: null, provenance: null, schemaVersion: '1.0.0' }, testProvenance());
  const { h, client } = await setup(reader);
  assert.equal((await h.surface.getAbstract(client, ref, 50, h.ctx)).value?.text, null);
});
test('材料读取：权限先于材料访问', async () => {
  const { h, client } = await setup();
  await assert.rejects(h.surface.getAbstract({ ...client, permissions: [] }, ref, 50, h.ctx), /权限/);
});
test('材料读取：附件、已删除和不存在的文献不读取材料', async () => {
  for (const entry of [libraryEntry({ itemKey: ref.itemKey, itemType: 'attachment' }), libraryEntry({ itemKey: ref.itemKey, deleted: true }), libraryEntry({ itemKey: 'OTHER' })]) {
    const reader = content();
    reader.readAbstract = async () => { throw new Error('不得调用'); };
    const { h, client } = await setup(reader, entry);
    assert.equal((await h.surface.getAbstract(client, ref, 50, h.ctx)).status, 'not_found');
  }
});
test('材料读取：上游错误保留状态而非空结果成功', async () => {
  const reader = content();
  reader.readAbstract = async () => failed(createProviderError({ message: '不可读', provider: 'test' }));
  const { h, client } = await setup(reader);
  assert.equal((await h.surface.getAbstract(client, ref, 50, h.ctx)).status, 'failed');
});
test('材料读取：片段分页不截断定位或遗漏下一片段', async () => {
  const { h, client } = await setup();
  const r = await h.surface.getTextChunks(client, ref, query, h.ctx);
  assert.equal(r.status, 'partial');
  assert.equal(r.value?.returnedCharacters, 11);
  assert.equal(r.value?.nextFragment, 2);
  assert.equal(r.value?.fragments[0]?.locator.page, null);
  assert.equal(r.value?.fragments[0]?.locator.kind, 'fragment');
  const next = await h.surface.getTextChunks(client, ref, { ...query, startFragment: 2 }, h.ctx);
  assert.equal(next.value?.fragments[0]?.text, 'third');
  assert.equal(next.value?.nextFragment, null);
  await assert.rejects(h.surface.getTextChunks(client, ref, { ...query, maxCharacters: 1 }, h.ctx), /完整片段/);
});
test('材料读取：来源截断和无 PDF/OCR 保留实际状态', async () => {
  const reader = content();
  const source = await reader.readText!(ref, 5, {} as never);
  reader.readText = async () => partial(source.value!, source.provenance!, '仅抽取部分内容');
  const { h, client } = await setup(reader);
  const r = await h.surface.getTextChunks(client, ref, { ...query, maxFragments: 40 }, h.ctx);
  assert.equal(r.value?.sourcePartial, true);
  reader.readText = async () => notFound([], '扫描件需要 OCR');
  const missing = await h.surface.getTextChunks(client, ref, query, h.ctx);
  assert.equal(missing.status, 'not_found');
  assert.match(missing.note ?? '', /OCR/);
});
test('材料读取：MCP 调用验证数量、页数和标识，支持结构化结果', async () => {
  const { h, client } = await setup();
  const rpc = createRpcHarness(h, client);
  for (const args of [{ item: ref, maxCharacters: 0 }, { item: ref, maxPages: 21 }, { item: ref, startFragment: -1 }, { item: ref, maxFragments: 41 }, { item: ref, maxPages: null }, { item: { libraryId: 1, itemID: 10 } }]) {
    const result = await rpc.call({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_text_chunks', arguments: args } });
    assert.equal(JSON.parse(result.body!).error.data.code, 'invalid_request');
  }
  const result = await rpc.call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_abstract', arguments: { item: ref } } });
  assert.equal(JSON.parse(result.body!).result.structuredContent.value.text, 'Existing abstract');
});
test('材料读取：未接线能力不可用，取消时不访问材料', async () => {
  const { h, client } = await setup();
  const caps = await h.surface.capabilities(client, h.ctx);
  assert.equal(caps.tools.find(t => t.name === 'get_abstract')?.available, true);
  assert.equal(caps.tools.find(t => t.name === 'get_text_chunks')?.available, true);
  const controller = new AbortController();
  controller.abort();
  assert.equal((await h.surface.getTextChunks(client, ref, query, { ...h.ctx, signal: controller.signal })).status, 'cancelled');
});
