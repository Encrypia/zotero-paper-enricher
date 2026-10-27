import { MIN_ABSTRACT_CHARACTERS } from '../../../contracts/abstract.js';
import { fieldLocator } from '../../../contracts/evidence.js';
import type { WorkIdentity } from '../../../contracts/identity.js';
import { invalidResponseError, ProviderIdentityMismatchError, ProviderRequestError } from '../http.js';
import { requestSourceJson } from './source-auth.js';
import { asRecord } from '../json.js';
import { cleanMarkup, normalizeDoi } from '../text.js';
import type { AbstractProvider } from './types.js';

const ID = 'openalex';

/** OpenAlex work 地址：优先用 DOI，其次用已有的 openAlexId（引用/推荐来的条目可能只有后者）。 */
export function openAlexWorkUrl(identity: WorkIdentity, select: string): string | null {
  const doi = normalizeDoi(identity.doi);
  if (doi) {
    return `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?select=${select}`;
  }
  const raw = identity.openAlexId?.trim();
  if (!raw) return null;
  const id = /^https?:\/\//i.test(raw) ? raw : `https://openalex.org/${raw}`;
  return `https://api.openalex.org/works/${id}?select=${select}`;
}

/** 由 abstract_inverted_index 还原正文；索引不完整时返回空串（不猜词序）。 */
export function reconstructOpenAlexAbstract(record: Record<string, unknown> | null): string {
  const index = record?.abstract_inverted_index;
  if (!index || typeof index !== 'object' || Array.isArray(index)) return '';
  const words = new Map<number, string>();
  for (const [word, positions] of Object.entries(index as Record<string, unknown>)) {
    if (!word || !Array.isArray(positions)) return '';
    for (const position of positions) {
      if (typeof position !== 'number' || !Number.isInteger(position) || position < 0 || position >= 10000) return '';
      if (words.has(position)) return '';
      words.set(position, word);
    }
  }
  if (!words.size) return '';
  const ordered: string[] = [];
  for (let indexOfWord = 0; indexOfWord < words.size; indexOfWord += 1) {
    const word = words.get(indexOfWord);
    if (word === undefined) return '';
    ordered.push(word);
  }
  return cleanMarkup(ordered.join(' '));
}

export const openAlexProvider: AbstractProvider = {
  id: ID,
  label: 'OpenAlex',
  runnableWithoutDoi: false,
  async find({ identity, ctx, http, retry, credential }) {
    const url = openAlexWorkUrl(identity, 'id,doi,abstract_inverted_index');
    if (!url) return { status: 'skipped', reason: '缺少 DOI 与 OpenAlex 标识' };
    const { data } = await requestSourceJson(http,url,ID,credential,ctx,retry);
    const work = asRecord(data);
    if (!work) throw new ProviderRequestError(invalidResponseError(ID, 'OpenAlex 响应不是对象'));
    const expected = normalizeDoi(identity.doi);
    const returned = normalizeDoi(work.doi);
    if (expected && returned && expected !== returned) {
      throw new ProviderIdentityMismatchError(ID, `OpenAlex 返回的 DOI 与条目不一致（${returned}）`);
    }
    const text = reconstructOpenAlexAbstract(work);
    if (!text) return { status: 'not_found', notes: ['OpenAlex 记录无摘要'] };
    if (text.length < MIN_ABSTRACT_CHARACTERS) {
      return { status: 'not_found', notes: [`OpenAlex 摘要过短（${text.length} 字符）`] };
    }
    return {
      status: 'found',
      text,
      sourceUrl: url,
      method: 'api',
      locator: fieldLocator('abstract'),
      matchedByTitleOnly: false,
      notes: [],
    };
  },
};
