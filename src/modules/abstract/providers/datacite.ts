import { MIN_ABSTRACT_CHARACTERS } from '../../../contracts/abstract.js';
import { fieldLocator } from '../../../contracts/evidence.js';
import { invalidResponseError, ProviderIdentityMismatchError, ProviderRequestError, requestJson } from '../http.js';
import { asArray, asRecord, asString } from '../json.js';
import { cleanMarkup, normalizeDoi } from '../text.js';
import type { AbstractProvider } from './types.js';

const ID = 'datacite';

/** DataCite 的摘要放在 descriptions 里，只取 descriptionType=Abstract 的项。 */
export function dataciteAbstract(attributes: Record<string, unknown> | null): string {
  return asArray(attributes?.descriptions)
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null)
    .filter((entry) => /^abstract$/i.test(asString(entry.descriptionType) ?? ''))
    .map((entry) => cleanMarkup(entry.description))
    .filter(Boolean)
    .join('\n\n');
}

export const dataciteProvider: AbstractProvider = {
  id: ID,
  label: 'DataCite',
  runnableWithoutDoi: false,
  async find({ identity, ctx, http, retry }) {
    const doi = normalizeDoi(identity.doi);
    if (!doi) return { status: 'skipped', reason: '缺少 DOI' };
    const url = `https://api.datacite.org/dois/${encodeURIComponent(doi)}`;
    const { data } = await requestJson(http, url, { provider: ID }, ctx, retry);
    const attributes = asRecord(asRecord(data)?.data)?.attributes;
    const record = asRecord(attributes);
    if (!record) throw new ProviderRequestError(invalidResponseError(ID, 'DataCite 响应缺少 data.attributes'));
    const returned = normalizeDoi(record.doi);
    if (returned && returned !== doi) {
      throw new ProviderIdentityMismatchError(ID, `DataCite 返回的 DOI 与条目不一致（${returned}）`);
    }
    const text = dataciteAbstract(record);
    if (!text) return { status: 'not_found', notes: ['DataCite 记录无摘要描述'] };
    if (text.length < MIN_ABSTRACT_CHARACTERS) {
      return { status: 'not_found', notes: [`DataCite 摘要过短（${text.length} 字符）`] };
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
