import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRequests, importToCollection, validateTarget } from '../../scripts/connector-import.mjs';

const ITEMS = [{ itemType: 'journalArticle', title: 'Paper A', DOI: '10.1000/a' }];

function fakeFetch(statuses) {
  const calls = [];
  let index = 0;
  const impl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const status = statuses[Math.min(index++, statuses.length - 1)];
    return { status, text: async () => '' };
  };
  return { impl, calls };
}

test('target 只接受 treeViewID：C80 / L1，不接受裸数字', () => {
  assert.equal(validateTarget('C80'), 'C80');
  assert.equal(validateTarget('L1'), 'L1');
  assert.throws(() => validateTarget('80'), /treeViewID/);
  assert.throws(() => validateTarget('C80x'), /treeViewID/);
  assert.throws(() => validateTarget(''), /treeViewID/);
});

test('每条 item 自动补唯一 id（否则会话互相覆盖）', () => {
  const { saveBody } = buildRequests({ items: [{ itemType: 'journalArticle', title: 'A' }, { itemType: 'journalArticle', title: 'B' }], target: 'C80', sessionID: 's' });
  assert.deepEqual(saveBody.items.map((item) => item.id), [1, 2]);
  assert.throws(() => buildRequests({ items: [{ itemType: 'journalArticle', id: 1 }, { itemType: 'journalArticle', id: 1 }], target: 'C80' }), /id 重复/);
});

test('请求体：saveItems 带 items/sessionID，updateSession 带 target', () => {
  const { sessionID, saveBody, updateBody } = buildRequests({ items: ITEMS, uri: 'https://x.test', target: 'C80', sessionID: 's1' });
  assert.equal(saveBody.sessionID, 's1');
  assert.deepEqual(saveBody.items.map(({ id, ...rest }) => rest), ITEMS);
  assert.equal(saveBody.uri, 'https://x.test');
  assert.deepEqual(updateBody, { sessionID: 's1', target: 'C80' });
  assert.equal(sessionID, 's1');
});

test('导入顺序：先 saveItems(201)，再 updateSession(200)，目标为 C80', async () => {
  const fetch = fakeFetch([201, 200]);
  const result = await importToCollection({ items: ITEMS, target: 'C80', fetchImpl: fetch.impl });
  assert.deepEqual(result, { sessionID: result.sessionID, saved: 201, updated: 200, target: 'C80', count: 1 });
  assert.equal(fetch.calls.length, 2);
  assert.match(fetch.calls[0].url, /\/connector\/saveItems$/);
  assert.equal(fetch.calls[0].body.sessionID, result.sessionID);
  assert.match(fetch.calls[1].url, /\/connector\/updateSession$/);
  assert.equal(fetch.calls[1].body.target, 'C80');
  assert.equal(fetch.calls[1].body.sessionID, result.sessionID);
});

test('saveItems 失败就不发 updateSession', async () => {
  const fetch = fakeFetch([500]);
  await assert.rejects(importToCollection({ items: ITEMS, target: 'C80', fetchImpl: fetch.impl }), /saveItems 失败：HTTP 500/);
  assert.equal(fetch.calls.length, 1);
});

test('updateSession 失败时明确提示“条目已创建但未进入目标”', async () => {
  const fetch = fakeFetch([201, 400]);
  await assert.rejects(
    importToCollection({ items: ITEMS, target: 'C80', fetchImpl: fetch.impl }),
    /updateSession 失败：HTTP 400.*未进入 C80/,
  );
});
