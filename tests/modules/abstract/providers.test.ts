import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockJobContext } from '../../../src/contracts/mocks/index.js';
import { fixtureIdentity } from '../../../src/contracts/mocks/index.js';
import { createProviderSetting, type CustomHttpSource } from '../../../src/contracts/settings.js';
import { createWorkIdentity } from '../../../src/contracts/identity.js';
import {
  ProviderIdentityMismatchError,
  ProviderRequestError,
  buildCustomSourceUrl,
  createCustomAbstractProvider,
  findBuiltinProvider,
  looksLikeChallengePage,
  parseHtmlMeta,
  parsePubmedXml,
  reconstructOpenAlexAbstract,
  type AbstractProviderArgs,
} from '../../../src/modules/abstract/index.js';
import {
  createFakeHttp,
  FAST_RETRY,
  jsonResponse,
  LONG_ABSTRACT,
  sequenceHandler,
  textResponse,
  urlRouter,
  type FakeHttp,
} from './helpers.js';

function providerArgs(http: FakeHttp, overrides: Partial<AbstractProviderArgs> = {}): AbstractProviderArgs {
  return {
    identity: fixtureIdentity({ doi: '10.3390/bios12070457' }),
    ctx: createMockJobContext({ jobId: 'job-provider' }),
    http: http.http,
    setting: createProviderSetting({ id: 'test', label: 'test' }),
    custom: null,
    credential: null,
    retry: FAST_RETRY,
    pdfText: null,
    doiTranslator: null,
    ...overrides,
  };
}

function builtin(id: string) {
  const provider = findBuiltinProvider(id);
  assert.ok(provider, `内置来源 ${id} 应存在`);
  return provider;
}

describe('OpenAlex', () => {
  it('由倒排索引还原摘要', () => {
    const record = {
      abstract_inverted_index: {
        Batteries: [0],
        need: [1],
        catalysts: [2],
      },
    };
    assert.equal(reconstructOpenAlexAbstract(record), 'Batteries need catalysts');
  });

  it('索引缺失或位置不连续时返回空串，不猜词序', () => {
    assert.equal(reconstructOpenAlexAbstract({}), '');
    assert.equal(
      reconstructOpenAlexAbstract({ abstract_inverted_index: { a: [0], b: [2] } }),
      '',
    );
  });

  it('DOI 不一致时按身份不匹配失败（不是网络错误）', async () => {
    const fake = createFakeHttp(() => jsonResponse({ doi: 'https://doi.org/10.9999/other' }, ''));
    await assert.rejects(
      () => builtin('openalex').find(providerArgs(fake)),
      (error: unknown) =>
        error instanceof ProviderIdentityMismatchError && error.providerError.code === 'identity_mismatch',
    );
  });
});

describe('Crossref', () => {
  it('返回摘要；DOI 有记录但无摘要时 not_found', async () => {
    const fake = createFakeHttp(() => jsonResponse({ message: { DOI: '10.3390/bios12070457' } }, ''));
    const outcome = await builtin('crossref').find(providerArgs(fake));
    assert.equal(outcome.status, 'not_found');
  });

  it('无 DOI 时不发请求', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const identity = createWorkIdentity({ title: '只有题名', matchedBy: ['title_author_year'], matchConfidence: 0.5 });
    const outcome = await builtin('crossref').find(providerArgs(fake, { identity }));
    assert.equal(outcome.status, 'skipped');
    assert.equal(fake.requests.length, 0);
  });
});

describe('Europe PMC', () => {
  it('逐条比对 DOI，不把第一条结果当目标文献', async () => {
    const fake = createFakeHttp(() =>
      jsonResponse(
        {
          resultList: {
            result: [
              { doi: '10.9999/other', abstractText: 'Wrong record abstract that is long enough to be used.' },
              { doi: '10.3390/bios12070457', abstractText: LONG_ABSTRACT },
            ],
          },
        },
        '',
      ),
    );
    const outcome = await builtin('europepmc').find(providerArgs(fake));
    assert.equal(outcome.status, 'found');
    if (outcome.status !== 'found') return;
    assert.equal(outcome.text, LONG_ABSTRACT);
  });
});

describe('PubMed XML', () => {
  const xml = `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>12345678</PMID>
    <Article><ArticleTitle>Zinc-air catalysts</ArticleTitle>
      <Abstract><AbstractText Label="BACKGROUND">Bifunctional catalysts are required for rechargeable zinc-air cells.</AbstractText>
      <AbstractText Label="RESULTS">The catalyst reached a narrow voltage gap and 500 hours of stable cycling.</AbstractText></Abstract>
      <AuthorList><Author><AffiliationInfo><Affiliation>Department of Chemistry, University of Tunis El Manar, Tunis, Tunisia</Affiliation></AffiliationInfo></Author></AuthorList>
    </Article></MedlineCitation>
    <PubmedData><ArticleIdList><ArticleId IdType="doi">10.3390/bios12070457</ArticleId></ArticleIdList></PubmedData>
  </PubmedArticle></PubmedArticleSet>`;

  it('解析 DOI、小标题摘要与作者单位', () => {
    const records = parsePubmedXml(xml);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.pmid, '12345678');
    assert.deepEqual(records[0]?.dois, ['10.3390/bios12070457']);
    assert.equal(records[0]?.abstractParts.length, 2);
    assert.equal(records[0]?.abstractParts[0]?.label, 'BACKGROUND');
    assert.match(records[0]?.affiliations[0] ?? '', /University of Tunis El Manar/);
  });

  it('损坏的 XML 返回空数组', () => {
    assert.deepEqual(parsePubmedXml('<html><parsererror /></html>'), []);
  });

  it('PubMed 摘要带小标题拼接后写入', async () => {
    const fake = createFakeHttp(
      urlRouter([
        { match: 'esearch.fcgi', response: jsonResponse({ esearchresult: { idlist: ['12345678'] } }, '') },
        { match: 'efetch.fcgi', response: textResponse(xml, '') },
      ]),
    );
    const outcome = await builtin('pubmed').find(providerArgs(fake));
    assert.equal(outcome.status, 'found');
    if (outcome.status !== 'found') return;
    assert.match(outcome.text, /^BACKGROUND: Bifunctional/);
    assert.equal(outcome.sourceUrl, 'https://pubmed.ncbi.nlm.nih.gov/12345678/');
  });
});

describe('出版社页面', () => {
  it('meta 解析与摘要读取', async () => {
    const html = `<html><head>
      <meta name="citation_doi" content="10.3390/bios12070457">
      <meta name="citation_abstract" content="Catalysts for zinc-air batteries are reported.">
      </head><body></body></html>`;
    const meta = parseHtmlMeta(html);
    assert.equal(meta.get('citation_doi'), '10.3390/bios12070457');
    const fake = createFakeHttp(() => textResponse(html, 'https://publisher.example/article'));
    const outcome = await builtin('publisher_page').find(providerArgs(fake));
    assert.equal(outcome.status, 'found');
    if (outcome.status !== 'found') return;
    assert.equal(outcome.sourceUrl, 'https://publisher.example/article');
  });

  it('人机校验页明确失败，不把整页当摘要', async () => {
    const html = '<html><head><title>Just a moment...</title></head></html>';
    assert.equal(looksLikeChallengePage(html), true);
    const fake = createFakeHttp(() => textResponse(html, 'https://publisher.example/article'));
    await assert.rejects(() => builtin('publisher_page').find(providerArgs(fake)), ProviderRequestError);
  });

  it('页面 DOI 与条目不一致时不采用', async () => {
    const html = `<meta name="citation_doi" content="10.9999/other">
      <meta name="citation_abstract" content="${LONG_ABSTRACT}">`;
    const fake = createFakeHttp(() => textResponse(html, ''));
    const outcome = await builtin('publisher_page').find(providerArgs(fake));
    assert.equal(outcome.status, 'not_found');
  });
});

const customSource: CustomHttpSource = {
  id: 'custom-1',
  label: '机构自建接口',
  moduleId: 'abstract',
  field: 'abstract',
  urlTemplate: 'https://example.org/api?doi={doi}',
  method: 'GET',
  headers: { Authorization: 'Bearer $credential' },
  credentialRef: 'cred-1',
  responsePath: 'data.abstract',
  timeoutMs: 5000,
  enabled: true,
  order: 0,
};

describe('自定义来源', () => {
  it('按模板填充 DOI 并带入凭据（凭据只进请求头）', async () => {
    const fake = createFakeHttp(() => jsonResponse({ data: { abstract: LONG_ABSTRACT } }, ''));
    const provider = createCustomAbstractProvider(customSource);
    const outcome = await provider.find(providerArgs(fake, { credential: 'secret-token-value' }));
    assert.equal(outcome.status, 'found');
    assert.equal(fake.requests[0]?.url, 'https://example.org/api?doi=10.3390%2Fbios12070457');
    assert.equal(fake.requests[0]?.options?.headers?.Authorization, 'Bearer secret-token-value');
    assert.equal(outcome.status === 'found' ? outcome.matchedByTitleOnly : true, false);
  });

  it('只允许 https', () => {
    const built = buildCustomSourceUrl(
      { ...customSource, urlTemplate: 'http://example.org/{doi}' },
      fixtureIdentity({ doi: '10.3390/bios12070457' }),
    );
    assert.match(built.problem ?? '', /https/);
  });

  it('缺少模板字段时不发请求并说明原因', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const provider = createCustomAbstractProvider({ ...customSource, urlTemplate: 'https://example.org/{pmid}', responsePath: 'data.abstract' });
    const identity = fixtureIdentity({ doi: '10.3390/bios12070457', pmid: null });
    const outcome = await provider.find(providerArgs(fake, { identity }));
    assert.equal(outcome.status, 'skipped');
    assert.match(outcome.status === 'skipped' ? outcome.reason : '', /pmid/);
    assert.equal(fake.requests.length, 0);
  });

  it('无强标识符时只能按题名查询，结果标记需人工复核', async () => {
    const fake = createFakeHttp(() => jsonResponse({ data: { abstract: LONG_ABSTRACT } }, ''));
    const provider = createCustomAbstractProvider({
      ...customSource,
      urlTemplate: 'https://example.org/api?title={title}',
      headers: {},
      credentialRef: null,
    });
    const identity = createWorkIdentity({
      title: 'Zinc air battery catalysts',
      matchedBy: ['title_author_year'],
      matchConfidence: 0.5,
    });
    const outcome = await provider.find(providerArgs(fake, { identity }));
    assert.equal(outcome.status, 'found');
    if (outcome.status !== 'found') return;
    assert.equal(outcome.matchedByTitleOnly, true);
    assert.match(outcome.notes.join(''), /需人工复核/);
  });

  it('缺少凭据时不发请求，按拒绝访问处理', async () => {
    const fake = createFakeHttp(() => jsonResponse({ data: { abstract: LONG_ABSTRACT } }, ''));
    const provider = createCustomAbstractProvider(customSource);
    await assert.rejects(
      () => provider.find(providerArgs(fake, { credential: null })),
      (error: unknown) => error instanceof ProviderRequestError && error.providerError.code === 'access_denied',
    );
    assert.equal(fake.requests.length, 0);
  });
});

describe('重试策略', () => {
  it('5xx 只重试一次；第二次成功返回结果', async () => {
    const doi = '10.3390/bios12070457';
    const fake = createFakeHttp(
      sequenceHandler([
        { status: 503, url: '', headers: {}, body: 'busy' },
        jsonResponse({ message: { DOI: doi, abstract: LONG_ABSTRACT } }, ''),
      ]),
    );
    const outcome = await builtin('crossref').find(providerArgs(fake));
    assert.equal(outcome.status, 'found');
    assert.equal(fake.requests.length, 2);
  });

  it('403 不重试', async () => {
    const fake = createFakeHttp(() => ({ status: 403, url: '', headers: {}, body: 'denied' }));
    await assert.rejects(
      () => builtin('crossref').find(providerArgs(fake)),
      (error: unknown) => error instanceof ProviderRequestError && error.providerError.code === 'access_denied',
    );
    assert.equal(fake.requests.length, 1);
  });
});
