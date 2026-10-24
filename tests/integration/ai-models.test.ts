import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAiModelLister } from '../../src/app/ai-models.js';
import type { HttpClient, HttpResponse } from '../../src/contracts/http.js';

function httpStub(body: string, status = 200): { client: HttpClient; calls: string[] } {
  const calls: string[] = [];
  const response: HttpResponse = { status, url: '', headers: {}, body };
  const client: HttpClient = {
    async request(url) {
      calls.push(url);
      return response;
    },
    async getJson() {
      throw new Error('不应走 getJson');
    },
  };
  return { client, calls };
}

function lister(options: { body?: string; status?: number; key?: string | null } = {}) {
  const { client, calls } = httpStub(options.body ?? '{"data":[]}', options.status ?? 200);
  const list = createAiModelLister({
    http: client,
    credentialProvider: {
      resolve: async () => (options.key === undefined ? 'sk-test' : options.key),
    },
  });
  return { list, calls };
}

describe('获取可用模型列表', () => {
  it('解析 OpenAI 兼容的 /models 响应并去重排序', async () => {
    const { list, calls } = lister({
      body: JSON.stringify({ data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4o' }, { id: 'gpt-4o' }] }),
    });
    const result = await list('https://api.openai.com/v1/', 'ref-1');
    assert.equal(result.ok, true);
    assert.deepEqual(result.models, ['gpt-4o', 'gpt-4o-mini']);
    assert.equal(calls[0], 'https://api.openai.com/v1/models', '末尾斜杠要被去掉');
  });

  it('地址为空或非 https 时不发请求', async () => {
    const { list, calls } = lister();
    assert.match((await list('', null)).note ?? '', /接口地址/);
    assert.match((await list('http://api.example.com/v1', null)).note ?? '', /https/);
    assert.equal(calls.length, 0);
  });

  it('没有凭据引用或凭据库里没有密钥时给出说明', async () => {
    const { list } = lister();
    assert.match((await list('https://api.example.com/v1', null)).note ?? '', /凭据引用/);
    const missing = lister({ key: null });
    assert.match((await missing.list('https://api.example.com/v1', 'ref-1')).note ?? '', /凭据库/);
  });

  it('HTTP 失败与空列表都明确说明', async () => {
    const unauthorized = lister({ body: 'nope', status: 401 });
    const failed = await unauthorized.list('https://api.example.com/v1', 'ref-1');
    assert.equal(failed.ok, false);
    assert.match(failed.note ?? '', /HTTP 401/);

    const empty = lister({ body: '{"data":[]}' });
    const none = await empty.list('https://api.example.com/v1', 'ref-1');
    assert.equal(none.ok, false);
    assert.match(none.note ?? '', /没有返回可用模型/);
  });
});
