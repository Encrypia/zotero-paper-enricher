import { MIN_ABSTRACT_CHARACTERS } from '../../../contracts/abstract.js';
import { fieldLocator } from '../../../contracts/evidence.js';
import { ProviderIdentityMismatchError, invalidResponseError, ProviderRequestError } from '../http.js';
import { requestSourceJson } from './source-auth.js';
import { asRecord } from '../json.js';
import { cleanMarkup, normalizeDoi } from '../text.js';
import type { AbstractProvider } from './types.js';

const ID = 'crossref';
const BASE = 'https://api.crossref.org/works/';

export const crossrefProvider: AbstractProvider = {
  id: ID,
  label: 'Crossref',
  runnableWithoutDoi: false,
  async find({ identity, ctx, http, retry, credential }) {
    const doi = normalizeDoi(identity.doi);
    if (!doi) return { status: 'skipped', reason: '缺少 DOI' };
    const url = `${BASE}${encodeURIComponent(doi)}`;
    const { data } = await requestSourceJson(http,url,ID,credential,ctx,retry);
    const message = asRecord(asRecord(data)?.message);
    if (!message) throw new ProviderRequestError(invalidResponseError(ID, 'Crossref 响应缺少 message'));
    const returned = normalizeDoi(message.DOI);
    if (returned && returned !== doi) {
      throw new ProviderIdentityMismatchError(ID, `Crossref 返回的 DOI 与条目不一致（${returned}）`);
    }
    const text = cleanMarkup(message.abstract);
    if (!text) return { status: 'not_found', notes: ['Crossref 有记录但未提供摘要'] };
    if (text.length < MIN_ABSTRACT_CHARACTERS) {
      return { status: 'not_found', notes: [`Crossref 摘要过短（${text.length} 字符）`] };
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
