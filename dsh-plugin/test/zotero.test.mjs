import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildToken,
  credentialCandidates,
  isWellFormedToken,
  parseRpcBody,
  pickActiveClient,
  readPrefs,
  unwrapToolResult,
} from '../lib/zotero.js';
import { clampInt, splitItemKeys, summarize } from '../lib/format.js';

test('prefs 解析剥离 Zotero 的字符串包一层 JSON', () => {
  const text = [
    String.raw`user_pref("extensions.zotero.paper-enricher.agent.clients", "\"[{\\\"clientId\\\":\\\"client-AAA\\\"}]\"");`,
    String.raw`user_pref("extensions.zotero.paper-enricher.agent.settings", "\"{\\\"enabled\\\":true}\"");`,
    'user_pref("unrelated.pref", 3);',
  ].join('\n');
  const prefs = readPrefs(text);
  assert.deepEqual(prefs.get('extensions.zotero.paper-enricher.agent.clients'), [{ clientId: 'client-AAA' }]);
  assert.deepEqual(prefs.get('extensions.zotero.paper-enricher.agent.settings'), { enabled: true });
  assert.equal(prefs.get('unrelated.pref'), 3);
});

test('只挑未撤销且有 read 权限的客户端，优先带写入权限的', () => {
  const list = [
    { clientId: 'client-REVOKED', permissions: ['read'], revokedAt: '2026-01-01T00:00:00.000Z' },
    { clientId: 'client-READ', permissions: ['read'], revokedAt: null },
    { clientId: 'client-WRITE', permissions: ['read', 'write_collection'], revokedAt: null },
    { clientId: 'client-NOPERM', permissions: ['fill_missing'], revokedAt: null },
  ];
  assert.equal(pickActiveClient(list)?.clientId, 'client-WRITE');
  assert.equal(pickActiveClient([list[0], list[1]])?.clientId, 'client-READ');
  assert.equal(pickActiveClient([]), null);
});

test('凭据格式校验与组装，短密钥直接拒绝', () => {
  const token = buildToken('client-ABC', 'a'.repeat(32));
  assert.equal(token, `peagent1.client-ABC.${'a'.repeat(32)}`);
  assert.ok(isWellFormedToken(token));
  assert.equal(buildToken('client-ABC', 'short'), null);
  assert.equal(isWellFormedToken('peagent1.client-ABC.short'), false);
  assert.equal(isWellFormedToken(''), false);
});

test('凭据候选只来自环境变量、prefs 与凭据存储，且不重复', () => {
  const { candidates, reason } = credentialCandidates({ DSH_ZOTERO_TOKEN: 'not-a-token' });
  assert.equal(candidates.length, 0);
  assert.match(reason ?? '', /peagent1/);
});

test('SSE 与纯 JSON 两种响应都能解析；坏正文返回 null 而不是抛错', () => {
  assert.deepEqual(parseRpcBody('{"jsonrpc":"2.0","id":1,"result":{}}'), { jsonrpc: '2.0', id: 1, result: {} });
  assert.deepEqual(
    parseRpcBody('event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n'),
    { jsonrpc: '2.0', id: 2, result: { ok: true } },
  );
  assert.equal(parseRpcBody('not json'), null);
  assert.equal(parseRpcBody(''), null);
});

test('工具结果优先取结构化内容，其次取文本里的 JSON', () => {
  assert.deepEqual(
    unwrapToolResult({ result: { structuredContent: { status: 'success', value: { items: [] } } } }),
    { status: 'success', value: { items: [] } },
  );
  assert.deepEqual(
    unwrapToolResult({ result: { content: [{ type: 'text', text: '{"status":"partial","value":null}' }] } }),
    { status: 'partial', value: null },
  );
  assert.deepEqual(
    unwrapToolResult({ result: { content: [{ type: 'text', text: 'plain' }] } })?.status,
    'unknown',
  );
  assert.equal(unwrapToolResult(null), null);
});

test('条目键解析去重，逗号与空白都算分隔', () => {
  assert.deepEqual(splitItemKeys('A1, B2  A1，C3'), ['A1', 'B2', 'C3']);
  assert.deepEqual(splitItemKeys(''), []);
  assert.deepEqual(splitItemKeys(undefined), []);
});

test('结果摘要带说明与错误，便于模型直接引用', () => {
  assert.equal(summarize({ status: 'success' }), '状态：success');
  assert.equal(summarize({ status: 'partial', note: '列表未抓全' }), '状态：partial（列表未抓全）');
  assert.equal(summarize({ status: 'failed', error: { message: '文库只读' } }), '状态：failed（文库只读）');
});

test('数值参数夹在范围内，非法值回落默认', () => {
  assert.equal(clampInt('50', 20, 1, 200), 50);
  assert.equal(clampInt(0, 20, 1, 200), 1);
  assert.equal(clampInt(999, 20, 1, 200), 200);
  assert.equal(clampInt('abc', 20, 1, 200), 20);
});
