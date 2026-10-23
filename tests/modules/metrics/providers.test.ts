import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { JournalMetricResult } from '../../../src/contracts/metrics.js';
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../../src/contracts/http.js';
import type { CustomHttpSource } from '../../../src/contracts/settings.js';
import { createCustomMetricsProvider } from '../../../src/modules/metrics/providers/custom-http.js';
import { createEasyScholarProvider } from '../../../src/modules/metrics/providers/easyscholar.js';
import { createMetricsService } from '../../../src/modules/metrics/service.js';
import { journalQuery, testContext } from './fixtures.js';

type Responder = (url: string, options?: HttpRequestOptions) => HttpResponse | Promise<HttpResponse>;

class FakeHttpClient implements HttpClient {
  readonly calls: { url: string; options: HttpRequestOptions | undefined }[] = [];
  private readonly responder: Responder;

  constructor(responder: Responder) {
    this.responder = responder;
  }

  async request(url: string, options?: HttpRequestOptions): Promise<HttpResponse> {
    this.calls.push({ url, options });
    return this.responder(url, options);
  }

  async getJson<T>(url: string, options?: HttpRequestOptions): Promise<{ data: T; response: HttpResponse }> {
    const response = await this.request(url, options);
    return { data: JSON.parse(response.body) as T, response };
  }
}

function responseOf(body: unknown, status = 200, url = 'https://example.invalid/metrics'): HttpResponse {
  return { status, url, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

function sourceOf(patch: Partial<CustomHttpSource> = {}): CustomHttpSource {
  return {
    id: 'custom-test',
    label: '测试端点',
    moduleId: 'metrics',
    field: 'partition',
    urlTemplate: 'https://example.invalid/metrics?issn={issn}&year={year}',
    method: 'GET',
    headers: {},
    credentialRef: null,
    responsePath: 'data',
    timeoutMs: 5000,
    enabled: true,
    order: 0,
    ...patch,
  };
}

const lookupOf = (journal = journalQuery(), years = [2023]) => ({
  journal,
  years,
  ctx: testContext(),
});

describe('自定义端点', () => {
  it('成功返回记录：ISSN 与请求一致时按 0.95 匹配', async () => {
    const client = new FakeHttpClient(() =>
      responseOf({
        data: [
          { issn: '1234-5679', system: 'jif', metricName: 'JIF', metric_year: 2023, value: 12.3, subject: null },
        ],
      }),
    );
    const provider = createCustomMetricsProvider({ source: sourceOf(), client });
    const outcome = await provider.lookup(lookupOf());
    assert.equal(outcome.status, 'ok');
    assert.equal(outcome.drafts.length, 1);
    assert.equal(outcome.drafts[0]?.value, 12.3);
    assert.equal(outcome.drafts[0]?.matchEvidence.matchedBy, 'issn');
    assert.equal(outcome.drafts[0]?.matchEvidence.confidence, 0.95);
    assert.equal(client.calls[0]?.url, 'https://example.invalid/metrics?issn=1234-5679&year=2023');
    assert.equal(outcome.drafts[0]?.provenance.provider, 'custom-test');
    assert.equal(outcome.drafts[0]?.provenance.sourceUrl, 'https://example.invalid/metrics');
  });

  it('响应缺少数值时保持 null（不是 0）', async () => {
    const client = new FakeHttpClient(() =>
      responseOf({ data: [{ issn: '1234-5679', system: 'cas_major', metric_year: 2023, quartile: '1区' }] }),
    );
    const provider = createCustomMetricsProvider({ source: sourceOf(), client });
    const outcome = await provider.lookup(lookupOf());
    assert.equal(outcome.status, 'ok');
    assert.equal(outcome.drafts[0]?.value, null);
    assert.equal(outcome.drafts[0]?.quartile, '1区');
  });

  it('HTTP 500：failed + server_error，不产出指标', async () => {
    const client = new FakeHttpClient(() => responseOf({ error: 'down' }, 500));
    const provider = createCustomMetricsProvider({ source: sourceOf(), client });
    const outcome = await provider.lookup(lookupOf());
    assert.equal(outcome.status, 'failed');
    assert.equal(outcome.drafts.length, 0);
    assert.equal(outcome.error?.code, 'server_error');
    assert.equal(outcome.error?.retryable, true);
    assert.equal(outcome.error?.httpStatus, 500);
  });

  it('响应缺少字段路径：invalid_response', async () => {
    const client = new FakeHttpClient(() => responseOf({ payload: { nested: [] } }));
    const provider = createCustomMetricsProvider({ source: sourceOf({ responsePath: 'data.items' }), client });
    const outcome = await provider.lookup(lookupOf());
    assert.equal(outcome.status, 'failed');
    assert.equal(outcome.error?.code, 'invalid_response');
  });

  it('返回的 ISSN 与查询不一致：identity_mismatch，不产出指标', async () => {
    const client = new FakeHttpClient(() =>
      responseOf({ data: [{ issn: '0028-0836', system: 'jif', metric_year: 2023, value: 1 }] }),
    );
    const provider = createCustomMetricsProvider({ source: sourceOf(), client });
    const outcome = await provider.lookup(lookupOf());
    assert.equal(outcome.status, 'failed');
    assert.equal(outcome.drafts.length, 0);
    assert.equal(outcome.error?.code, 'identity_mismatch');
    assert.equal(outcome.error?.retryable, false);
  });

  it('缺少凭据时不发起请求', async () => {
    const client = new FakeHttpClient(() => responseOf({ data: [] }));
    const provider = createCustomMetricsProvider({
      source: sourceOf({ headers: { Authorization: 'Bearer $credential' }, credentialRef: 'secret-ref' }),
      client,
      credential: null,
    });
    assert.equal(provider.availability(lookupOf()).available, false);
    const outcome = await provider.lookup(lookupOf());
    assert.equal(outcome.status, 'skipped');
    assert.equal(client.calls.length, 0);
  });

  it('凭据只用于请求头，不出现在错误消息中', async () => {
    const client = new FakeHttpClient(() => responseOf({}, 401));
    const provider = createCustomMetricsProvider({
      source: sourceOf({ headers: { Authorization: 'Bearer $credential' }, credentialRef: 'secret-ref' }),
      client,
      credential: 'top-secret-key',
    });
    const outcome = await provider.lookup(lookupOf());
    assert.equal(outcome.status, 'failed');
    assert.equal(client.calls[0]?.options?.headers?.Authorization, 'Bearer top-secret-key');
    assert.ok(!(outcome.error?.message ?? '').includes('top-secret-key'));
  });

  it('非 https 自定义端点被拒绝', () => {
    const client = new FakeHttpClient(() => responseOf({ data: [] }));
    const provider = createCustomMetricsProvider({
      source: sourceOf({ urlTemplate: 'http://example.invalid/x?issn={issn}' }),
      client,
    });
    const availability = provider.availability(lookupOf());
    assert.equal(availability.available, false);
    assert.match(availability.reason ?? '', /https/);
  });

  it('模板占位符无对应值时跳过，不发出空参数请求', async () => {
    const client = new FakeHttpClient(() => responseOf({ data: [] }));
    const provider = createCustomMetricsProvider({
      source: sourceOf({ urlTemplate: 'https://example.invalid/x?doi={doi}' }),
      client,
    });
    const outcome = await provider.lookup(lookupOf());
    assert.equal(outcome.status, 'skipped');
    assert.match(outcome.note ?? '', /doi/);
    assert.equal(client.calls.length, 0);
  });

  it('非法 JSON：invalid_response', async () => {
    const client = new FakeHttpClient(() => ({ status: 200, url: 'https://example.invalid/metrics', headers: {}, body: '<html>' }));
    const provider = createCustomMetricsProvider({ source: sourceOf(), client });
    const outcome = await provider.lookup(lookupOf());
    assert.equal(outcome.status, 'failed');
    assert.equal(outcome.error?.code, 'invalid_response');
  });
});

describe('easyScholar 接口', () => {
  it('未配置端点/密钥时不发起请求，也不产出伪指标', async () => {
    const client = new FakeHttpClient(() => responseOf({ data: [] }));
    const provider = createEasyScholarProvider({ client, credentialRef: null });
    const availability = provider.availability(lookupOf());
    assert.equal(availability.available, false);
    assert.match(availability.reason ?? '', /未核实/);

    const result = await createMetricsService({ providers: [provider] }).lookupJournal(
      journalQuery(),
      [2023],
      testContext(),
    );
    assert.equal(result.status, 'not_found');
    assert.equal(result.value, null);
    assert.equal(client.calls.length, 0);
    assert.equal(result.attempts[0]?.status, 'not_requested');
  });

  it('缺少凭据时不发起请求', () => {
    const client = new FakeHttpClient(() => responseOf({ data: [] }));
    const provider = createEasyScholarProvider({
      client,
      credentialRef: 'easyscholar-key',
      endpointTemplate: 'https://example.invalid/es?issn={issn}',
      responsePath: 'data',
      headers: { 'X-Api-Key': '$credential' },
    });
    const availability = provider.availability(lookupOf());
    assert.equal(availability.available, false);
    assert.match(availability.reason ?? '', /凭据/);
  });

  it('显式配置端点后可取到数据，但结果标记为未核实（partial）', async () => {
    const client = new FakeHttpClient(() =>
      responseOf({ data: [{ issn: '1234-5679', system: 'jif', metric_year: 2023, value: 8.8 }] }),
    );
    const provider = createEasyScholarProvider({
      client,
      credentialRef: 'easyscholar-key',
      credential: 'k',
      endpointTemplate: 'https://example.invalid/es?issn={issn}',
      responsePath: 'data',
      headers: { 'X-Api-Key': '$credential' },
    });
    const result: JournalMetricResult = await createMetricsService({ providers: [provider] }).lookupJournal(
      journalQuery(),
      [2023],
      testContext(),
    );
    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /未核实/);
    assert.equal(result.value?.length, 1);
    assert.equal(result.value?.[0]?.value, 8.8);
    assert.equal(client.calls[0]?.options?.headers?.['X-Api-Key'], 'k');
  });
});
