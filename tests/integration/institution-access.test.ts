import assert from 'node:assert/strict';
import test from 'node:test';
import { createInstitutionAccess, institutionDoiUrl } from '../../src/app/adapters/institution-access.js';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import type { JobContext } from '../../src/contracts/jobs.js';

const ctx = (): JobContext => ({ jobId: 'find-fulltext', signal: new AbortController().signal }) as JobContext;

test('查找全文只走外部浏览器：没有 PDF 的期刊返回 doi.org 地址，不调用任何内部下载', async () => {
  const z = createFakeZotero({ items: [{ key: 'PAPER', itemType: 'journalArticle', fields: { DOI: '10.1000/test' } }] });
  let resolvers = 0, downloads = 0;
  z.Attachments!.getFileResolvers = async () => { resolvers++; return []; };
  z.Attachments!.addFileFromURLs = async () => { downloads++; return null; };
  const access = createInstitutionAccess(createMemoryPrefAccess(), z);
  const result = await access.ensureFulltext!({ libraryId: 1, itemKey: 'PAPER' }, ctx(), { number: 1, total: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.pending, true);
  assert.equal(result.externalUrl, 'https://doi.org/10.1000/test');
  assert.equal(result.added, false);
  assert.equal(resolvers, 0, '不再走 Zotero 内部全文来源');
  assert.equal(downloads, 0, '不再在内部浏览器/下载器里获取 PDF');
});

test('没有 DOI 的条目直接失败，不打开浏览器', async () => {
  const z = createFakeZotero({ items: [{ key: 'NODOI', itemType: 'journalArticle', fields: { title: 'x' } }] });
  const access = createInstitutionAccess(createMemoryPrefAccess(), z);
  const result = await access.ensureFulltext!({ libraryId: 1, itemKey: 'NODOI' }, ctx(), { number: 1, total: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.externalUrl, undefined);
  assert.match(result.message, /无 DOI/);
});

test('本地已有 PDF：直接按已有处理，不返回外部地址', async () => {
  const z = createFakeZotero({ items: [{ key: 'LOCAL', itemType: 'journalArticle', fields: { DOI: '10.1000/local' }, attachments: [{ key: 'PDF', contentType: 'application/pdf', fileExists: true }] }] });
  const access = createInstitutionAccess(createMemoryPrefAccess(), z);
  const result = await access.ensureFulltext!({ libraryId: 1, itemKey: 'LOCAL' }, ctx(), { number: 1, total: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.externalUrl, undefined);
  assert.match(result.message, /已有/);
});

test('附件记录里有 PDF 但本地没有文件：当作已有，不外部打开也不重复下载', async () => {
  const z = createFakeZotero({ items: [{ key: 'CLOUD', itemType: 'journalArticle', fields: { DOI: '10.1000/cloud' }, attachments: [{ key: 'PDF', contentType: 'application/pdf', fileExists: false }] }] });
  const access = createInstitutionAccess(createMemoryPrefAccess(), z);
  const result = await access.ensureFulltext!({ libraryId: 1, itemKey: 'CLOUD' }, ctx(), { number: 1, total: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.externalUrl, undefined);
  assert.match(result.message, /已有 PDF/);
});

test('外部浏览器打开：代理模板只包 DOI 链接，其它 URL 原样打开；关闭代理后恢复普通 DOI', () => {
  const prefs = createMemoryPrefAccess(), z = createFakeZotero(), urls: string[] = [];
  z.launchURL = (url) => { urls.push(url); };
  const access = createInstitutionAccess(prefs, z);
  const config = { provider: 'proxy' as const, openDoi: true, loginUrl: 'https://library.example/login', proxyTemplate: 'https://proxy.example/login?url={url}' };
  access.write(config);
  access.openUrl('https://doi.org/10.1016/test(99)123');
  assert.equal(urls[0], 'https://proxy.example/login?url=https%3A%2F%2Fdoi.org%2F10.1016%2Ftest(99)123');
  access.openUrl('https://api.openalex.org/');
  assert.equal(urls.at(-1), 'https://api.openalex.org/');
  access.write({ ...config, openDoi: false });
  access.openUrl('https://doi.org/10.1000/test');
  assert.equal(urls.at(-1), 'https://doi.org/10.1000/test');
  assert.throws(() => institutionDoiUrl({ ...config, proxyTemplate: 'javascript:{doi}' }, '10.1000/test'));
  assert.throws(() => access.write({ ...config, loginUrl: 'https://user:password@example.org' }));
  assert.throws(() => access.write({ ...config, proxyTemplate: 'https://proxy.example/no-placeholder' }));
});
