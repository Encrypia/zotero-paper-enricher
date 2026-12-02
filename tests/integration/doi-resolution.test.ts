import assert from 'node:assert/strict';
import test from 'node:test';
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../src/contracts/http.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { createDoiResolutionChecker, describeDoiResolution } from '../../src/app/adapters/doi-resolution.js';

/** 记录请求并按脚本返回状态；status 为 'throw' 时模拟网络异常。 */
function fakeHttp(responses: Array<number | 'throw'>) {
  const calls: string[] = [];
  const http: HttpClient = {
    async request(url: string, _options?: HttpRequestOptions): Promise<HttpResponse> {
      calls.push(url);
      const next = responses.shift() ?? 'throw';
      if (next === 'throw') throw new Error('network down');
      return { status: next, url, headers: {}, body: '' };
    },
    async getJson<T>(): Promise<{ data: T; response: HttpResponse }> {
      throw new Error('not used');
    },
  };
  return { http, calls };
}

test('DOI 能在 doi.org 解析 -> valid；未注册（404）-> not_found', async () => {
  const { http, calls } = fakeHttp([200, 404]);
  const prefs = createMemoryPrefAccess();
  const checker = createDoiResolutionChecker({ http, prefs, now: () => '2026-12-02T00:00:00.000Z' });

  const good = await checker.check('10.1103/PhysRevLett.116.061102');
  assert.equal(good.status, 'valid');
  assert.equal(calls[0], 'https://doi.org/api/handles/10.1103/physrevlett.116.061102', '规范化后小写并走 handle API');

  const bad = await checker.check('10.1364/col.17.020007');
  assert.equal(bad.status, 'not_found');
  assert.match(bad.reason ?? '', /未找到/);
});

test('格式合法但没注册的 DOI 不能再被判成有效（用户点链接才发现 404 的那类）', async () => {
  const { http } = fakeHttp([404]);
  const prefs = createMemoryPrefAccess();
  const checker = createDoiResolutionChecker({ http, prefs, now: () => '2026-12-02T00:00:00.000Z' });
  const result = await checker.check('10.1364/COL.17.020007');
  assert.equal(result.status, 'not_found');
  assert.equal(result.doi, '10.1364/col.17.020007');
});

test('示例/测试 DOI 与格式错误不查网络，直接判无效', async () => {
  const { http, calls } = fakeHttp([]);
  const prefs = createMemoryPrefAccess();
  const checker = createDoiResolutionChecker({ http, prefs, now: () => '2026-12-02T00:00:00.000Z' });

  const placeholder = await checker.check('10.1000/zoterotest');
  assert.equal(placeholder.status, 'invalid');
  assert.match(placeholder.reason ?? '', /示例|测试/);

  const malformed = await checker.check('not-a-doi');
  assert.equal(malformed.status, 'invalid');
  assert.equal(calls.length, 0, '完全不发请求');
});

test('结论会缓存；网络故障不写缓存，下次仍重试', async () => {
  const { http, calls } = fakeHttp([200, 'throw', 200]);
  const prefs = createMemoryPrefAccess();
  let now = '2026-12-02T00:00:00.000Z';
  const checker = createDoiResolutionChecker({ http, prefs, now: () => now });

  await checker.check('10.1000/valid-one');
  // 10.1000 前缀会被判为示例 DOI，换一个正常前缀。
  const prefixed = '10.9999/valid-one';
  await checker.check(prefixed);
  assert.equal(calls.length, 1);

  // 命中缓存，不再请求。
  const cached = await checker.check(prefixed);
  assert.equal(cached.status, 'valid');
  assert.equal(calls.length, 1);

  // 另一个 DOI 首次请求抛异常：unknown，且不缓存。
  const unknown = await checker.check('10.9999/flaky');
  assert.equal(unknown.status, 'unknown');
  assert.equal(calls.length, 2);
  const retry = await checker.check('10.9999/flaky');
  assert.equal(retry.status, 'valid');
  assert.equal(calls.length, 3);

  // 缓存 30 天后过期，会重新询问。
  now = '2027-01-05T00:00:00.000Z';
  await checker.check(prefixed);
  assert.equal(calls.length, 4);
});

test('缓存跨实例持久化（存进 prefs）', async () => {
  const prefs = createMemoryPrefAccess();
  const first = fakeHttp([200]);
  await createDoiResolutionChecker({ http: first.http, prefs, now: () => '2026-12-02T00:00:00.000Z' }).check('10.9999/persisted');
  assert.equal(first.calls.length, 1);

  const second = fakeHttp([]);
  const again = await createDoiResolutionChecker({ http: second.http, prefs, now: () => '2026-12-03T00:00:00.000Z' }).check('10.9999/persisted');
  assert.equal(again.status, 'valid');
  assert.equal(second.calls.length, 0, '新实例直接读缓存');
});

test('状态文案覆盖四种结论', () => {
  assert.match(describeDoiResolution('valid'), /可解析/);
  assert.match(describeDoiResolution('not_found'), /未找到/);
  assert.match(describeDoiResolution('invalid', '示例/测试 DOI'), /示例/);
  assert.match(describeDoiResolution('unknown'), /网络/);
});
