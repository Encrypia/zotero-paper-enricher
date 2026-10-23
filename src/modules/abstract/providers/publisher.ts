import { MIN_ABSTRACT_CHARACTERS } from '../../../contracts/abstract.js';
import { fieldLocator } from '../../../contracts/evidence.js';
import { createProviderError } from '../../../contracts/errors.js';
import { ProviderRequestError, requestText } from '../http.js';import { cleanMarkup, doisMatch, normalizeDoi } from '../text.js';
import type { AbstractProvider } from './types.js';

const ID = 'publisher_page';

/** 只取 `<meta>`，用引号感知扫描，避免 content 里出现 `>` 时截断。 */
function findMetaTags(html: string): string[] {
  const tags: string[] = [];
  const lower = html.toLowerCase();
  let index = 0;
  for (;;) {
    const start = lower.indexOf('<meta', index);
    if (start < 0) break;
    let cursor = start + 5;
    let quote: string | null = null;
    for (; cursor < html.length; cursor += 1) {
      const char = html[cursor];
      if (quote) {
        if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === '>') break;
    }
    tags.push(html.slice(start, Math.min(cursor + 1, html.length)));
    index = cursor + 1;
  }
  return tags;
}

function parseAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const pattern = /([^\s=/<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  for (const match of tag.matchAll(pattern)) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (!attributes.has(name)) attributes.set(name, value);
  }
  return attributes;
}

/** 提取页面 meta；键名统一小写，重复键保留第一次出现的值。 */
export function parseHtmlMeta(html: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const tag of findMetaTags(html)) {
    const attributes = parseAttributes(tag);
    const key = (attributes.get('name') ?? attributes.get('property') ?? attributes.get('http-equiv') ?? '').toLowerCase();
    const content = attributes.get('content');
    if (!key || content === undefined) continue;
    if (!values.has(key)) values.set(key, cleanMarkup(content));
  }
  return values;
}

/** 出版社的反爬/人机校验页：明确告知需要手动粘贴，而不是把它当摘要。 */
export function looksLikeChallengePage(html: string): boolean {
  const head = html.slice(0, 12000);
  if (/citation_abstract|dcterms\.abstract/i.test(head)) return false;
  return /captcha|just a moment|enable javascript|cf-browser-verification|verify.{0,30}(?:robot|human)/i.test(head);
}

export const publisherPageProvider: AbstractProvider = {
  id: ID,
  label: '出版社页面',
  runnableWithoutDoi: false,
  async find({ identity, ctx, http, retry }) {
    const doi = normalizeDoi(identity.doi);
    if (!doi) return { status: 'skipped', reason: '缺少 DOI' };
    const url = `https://doi.org/${encodeURIComponent(doi)}`;
    const response = await requestText(
      http,
      url,
      { provider: ID, headers: { Accept: 'text/html,application/xhtml+xml' } },
      ctx,
      retry,
    );
    const html = response.body ?? '';
    if (!html.trim()) {
      throw new ProviderRequestError(
        createProviderError({ message: '出版社返回空页面，可打开 DOI 页面后手动粘贴摘要', provider: ID }),
      );
    }
    if (looksLikeChallengePage(html)) {
      throw new ProviderRequestError(
        createProviderError({ message: '出版社页面需要浏览器验证，请打开 DOI 页面后手动粘贴摘要', provider: ID }),
      );
    }
    const meta = parseHtmlMeta(html);
    const doiMeta = meta.get('citation_doi') ?? meta.get('dc.identifier') ?? meta.get('prism.doi') ?? null;
    if (!doiMeta || !doisMatch(doiMeta, doi)) {
      return { status: 'not_found', notes: ['出版社页面未提供可核对的 DOI 元数据'] };
    }
    const abstract = meta.get('citation_abstract') ?? meta.get('dcterms.abstract') ?? '';
    if (!abstract) return { status: 'not_found', notes: ['出版社页面有 DOI 元数据但无摘要'] };
    if (abstract.length < MIN_ABSTRACT_CHARACTERS) {
      return { status: 'not_found', notes: [`出版社摘要过短（${abstract.length} 字符）`] };
    }
    return {
      status: 'found',
      text: abstract,
      sourceUrl: response.url || url,
      method: 'html-meta',
      locator: fieldLocator('abstract'),
      matchedByTitleOnly: false,
      notes: [],
    };
  },
};
