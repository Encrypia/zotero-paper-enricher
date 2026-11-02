import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentContentReader } from '../../src/contracts/agent.js';
import { createWorkAffiliation } from '../../src/contracts/affiliation.js';
import { fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { succeeded, failed } from '../../src/contracts/results.js';
import { createProviderError } from '../../src/contracts/errors.js';
import { createFakeEnrichment, createFakeLibrary, createHarness, libraryEntry } from './fakes.js';
import { createRpcHarness } from './transport-helpers.js';
import { isReadOnlyTool } from '../../src/agent/surface.js';

const item = { libraryId: 1, itemKey: 'AUTHOR01' };
const other = { libraryId: 1, itemKey: 'AUTHOR02' };
const provenance = fixtureProvenance({ provider: 'openalex' });
const affiliation = createWorkAffiliation({ institutions: [{ institutionName: 'Author Research Institute', rorId: 'https://ror.org/012345678', countryCode: 'US', countryName: 'United States', rawText: 'Private affiliation evidence text', isCorresponding: true, provenance }], countries: ['US'], manualEdited: true, provenance });
function content(readAffiliation: NonNullable<AgentContentReader['readAffiliation']>): AgentContentReader {
  return { readAffiliation, readNote: async () => null, readKeywords: async () => null };
}
function library() { return createFakeLibrary({ entries: [libraryEntry({ itemKey: item.itemKey }), libraryEntry({ itemKey: other.itemKey })] }); }

test('机构接口保留机构/国家配对、ROR、来源和人工编辑标记，未保存独立返回 null', async () => {
  const harness = await createHarness({ library: library(), content: content(async ref => succeeded(ref.itemKey === item.itemKey ? affiliation : null, provenance)) });
  const { client } = await harness.pair();
  const result = await harness.surface.getAffiliations(client, [item, other], harness.ctx);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.value?.items[0], { item, affiliation, hasAffiliation: true });
  assert.deepEqual(result.value?.items[1], { item: other, affiliation: null, hasAffiliation: false });
  assert.ok(isReadOnlyTool('get_affiliations'));
  const audit = await harness.activity.queryEvents({ clientId: client.clientId, jobId: null, operationId: null, item: null, since: null, until: null, kinds: ['request_accepted'], cursor: null, limit: 100 });
  assert.ok(audit.items.some(event => event.details?.tool === 'get_affiliations'));
  assert.ok(!JSON.stringify(audit).includes('Private affiliation evidence text'));
  assert.ok(!JSON.stringify(audit).includes('Author Research Institute'));
});

test('附件、删除与不存在的条目不交给机构读取端口，返回 partial', async () => {
  const calls: string[] = [];
  const harness = await createHarness({ library: createFakeLibrary({ entries: [libraryEntry({ itemKey: item.itemKey }), libraryEntry({ itemKey: 'ATTACH01', itemType: 'attachment' }), libraryEntry({ itemKey: 'DELETED1', deleted: true })] }), content: content(async ref => { calls.push(ref.itemKey); return succeeded(affiliation, provenance); }) });
  const { client } = await harness.pair();
  const result = await harness.surface.getAffiliations(client, [item, ...['ATTACH01','DELETED1','MISSING1'].map(itemKey => ({ libraryId: 1, itemKey }))], harness.ctx);
  assert.equal(result.status, 'partial'); assert.equal(result.value?.items.length, 1);
  assert.deepEqual(calls, [item.itemKey]); assert.match(result.note!, /3 个/);
});

test('全部条目不存在时 not_found，不把它们报告为没有机构', async () => {
  const harness = await createHarness({ library: createFakeLibrary({ entries: [] }), content: content(async () => { throw new Error('must not call'); }) });
  const { client } = await harness.pair();
  const result = await harness.surface.getAffiliations(client, [item], harness.ctx);
  assert.equal(result.status, 'not_found'); assert.equal(result.value, null);
});

test('一个读取失败时 partial，其余照常返回，不能用 hasAffiliation=false 掩盖错误', async () => {
  const harness = await createHarness({ library: library(), content: content(async ref => ref.itemKey === item.itemKey ? succeeded(affiliation, provenance) : failed(createProviderError({ provider: 'storage', message: 'disk failure' }))) });
  const { client } = await harness.pair();
  const result = await harness.surface.getAffiliations(client, [item, other], harness.ctx);
  assert.equal(result.status, 'partial'); assert.equal(result.value?.items.length, 1); assert.match(result.note!, /1 个条目机构读取失败/);
});

test('存储损坏或文库读取失败明确 failed，异常正文不回显', async () => {
  const harness = await createHarness({ library: library(), content: content(async () => { throw new Error('private internal value'); }) });
  const { client } = await harness.pair();
  const result = await harness.surface.getAffiliations(client, [item], harness.ctx);
  assert.equal(result.status, 'failed'); assert.equal(result.value, null); assert.ok(!JSON.stringify(result).includes('private internal value'));
  const broken = createFakeLibrary({ entries: [], failure: 'failed' });
  broken.get = async () => failed(createProviderError({ message: 'library unavailable' }));
  const second = await createHarness({ library: broken, content: content(async () => { throw new Error('must not call'); }) });
  assert.equal((await second.surface.getAffiliations((await second.pair()).client, [item], second.ctx)).status, 'failed');
});

test('缺 read 或已撤销客户端不能读取机构', async () => {
  let calls = 0;
  const harness = await createHarness({ library: library(), content: content(async () => { calls++; return succeeded(affiliation, provenance); }) });
  const { client } = await harness.pair();
  await assert.rejects(harness.surface.getAffiliations({ ...client, permissions: [] }, [item], harness.ctx));
  await assert.rejects(harness.surface.getAffiliations({ ...client, revokedAt: harness.ctx.now() }, [item], harness.ctx));
  assert.equal(calls, 0);
});

test('未接线时能力不可用，调用 not_ready，不能冒充无机构数据', async () => {
  const harness = await createHarness({ library: library(), enrichment: createFakeEnrichment() });
  const { client } = await harness.pair();
  const caps = await harness.surface.capabilities(client, harness.ctx);
  assert.equal(caps.tools.find(tool => tool.name === 'get_affiliations')?.available, false);
  await assert.rejects(harness.surface.getAffiliations(client, [item], harness.ctx), /未接线/);
});

test('取消后不继续读取，空批次和超限被拒绝', async () => {
  const controller = new AbortController(); let calls = 0;
  const harness = await createHarness({ library: library(), limits: { maxItemsPerLookup: 2 }, content: content(async () => { calls++; controller.abort(); return succeeded(affiliation, provenance); }) });
  const { client } = await harness.pair();
  const result = await harness.surface.getAffiliations(client, [item, other], { ...harness.ctx, signal: controller.signal });
  assert.equal(result.status, 'cancelled'); assert.equal(calls, 1);
  await assert.rejects(harness.surface.getAffiliations(client, [], harness.ctx), /不能为空/);
  await assert.rejects(harness.surface.getAffiliations(client, [item, other, item], harness.ctx), /最多/);
});

test('MCP 发现只读工具并调用，输入必须是 libraryId+itemKey', async () => {
  const harness = await createHarness({ library: library(), enrichment: createFakeEnrichment(), content: content(async () => succeeded(affiliation, provenance)) });
  const { client } = await harness.pair(); const rpc = createRpcHarness(harness, client);
  const listed = JSON.parse((await rpc.call({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).body!);
  assert.equal(listed.result.tools.find((tool: { name: string }) => tool.name === 'get_affiliations').annotations.readOnlyHint, true);
  const result = JSON.parse((await rpc.call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_affiliations', arguments: { items: [item] } } })).body!);
  assert.equal(result.result.isError, false); assert.equal(result.result.structuredContent.value.items[0].affiliation.institutions[0].institutionName, affiliation.institutions[0]!.institutionName);
  const invalid = JSON.parse((await rpc.call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_affiliations', arguments: { items: [{ itemID: 1 }] } } })).body!);
  assert.ok(invalid.error || invalid.result?.isError);
});

test('读取期间取消并抛异常仍报告 cancelled，而不是存储失败', async () => {
  const controller = new AbortController();
  const harness = await createHarness({ library: library(), content: content(async () => { controller.abort(); throw new Error('aborted'); }) });
  const { client } = await harness.pair();
  assert.equal((await harness.surface.getAffiliations(client, [item], { ...harness.ctx, signal: controller.signal })).status, 'cancelled');
});
