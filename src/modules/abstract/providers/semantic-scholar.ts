import { MIN_ABSTRACT_CHARACTERS } from '../../../contracts/abstract.js';
import { fieldLocator } from '../../../contracts/evidence.js';
import { invalidResponseError, ProviderIdentityMismatchError, ProviderRequestError } from '../http.js';
import { requestSourceJson } from './source-auth.js';
import { asRecord, asString } from '../json.js';
import { cleanMarkup, normalizeDoi } from '../text.js';
import type { AbstractProvider } from './types.js';

const ID = 'semantic_scholar';

export const semanticScholarProvider: AbstractProvider = {
  id: ID,
  label: 'Semantic Scholar',
  runnableWithoutDoi: false,
  async find({ identity, ctx, http, retry, credential }) {
    const doi = normalizeDoi(identity.doi);
    if (!doi) return { status: 'skipped', reason: '缺少 DOI' };
    const url =
      `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}` +
      '?fields=title,abstract,externalIds,url';
    const { data } = await requestSourceJson(http,url,ID,credential,ctx,retry);
    const record = asRecord(data);
    if (!record) throw new ProviderRequestError(invalidResponseError(ID, 'Semantic Scholar 响应不是对象'));
    const returned = normalizeDoi(asRecord(record.externalIds)?.DOI);
    if (returned && returned !== doi) {
      throw new ProviderIdentityMismatchError(ID, `Semantic Scholar 返回的 DOI 与条目不一致（${returned}）`);
    }
    if (!returned) return { status: 'not_found', notes: ['Semantic Scholar 记录无 DOI，无法核对身份'] };
    const text = cleanMarkup(asString(record.abstract));
    if (!text) return { status: 'not_found', notes: ['Semantic Scholar 记录无摘要'] };
    if (text.length < MIN_ABSTRACT_CHARACTERS) {
      return { status: 'not_found', notes: [`Semantic Scholar 摘要过短（${text.length} 字符）`] };
    }
    return {
      status: 'found',
      text,
      sourceUrl: asString(record.url) ?? url,
      method: 'api',
      locator: fieldLocator('abstract'),
      matchedByTitleOnly: false,
      notes: [],
    };
  },
};
