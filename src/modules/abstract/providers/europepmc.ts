import { MIN_ABSTRACT_CHARACTERS } from '../../../contracts/abstract.js';
import { fieldLocator } from '../../../contracts/evidence.js';
import { invalidResponseError, ProviderRequestError, requestJson } from '../http.js';
import { asArray, asRecord, asString } from '../json.js';
import { cleanMarkup, doisMatch, normalizeDoi } from '../text.js';
import type { AbstractProvider } from './types.js';

const ID = 'europepmc';

/** Europe PMC 用 DOI 检索后逐条比对 DOI，第一条不一定就是目标文献。 */
export function selectEuropePmcRecord(data: unknown, doi: string): Record<string, unknown> | null {
  const results = asArray(asRecord(asRecord(data)?.resultList)?.result);
  for (const entry of results) {
    const record = asRecord(entry);
    if (record && doisMatch(record.doi, doi)) return record;
  }
  return null;
}

export const europePmcProvider: AbstractProvider = {
  id: ID,
  label: 'Europe PMC',
  runnableWithoutDoi: false,
  async find({ identity, ctx, http, retry }) {
    const doi = normalizeDoi(identity.doi);
    if (!doi) return { status: 'skipped', reason: '缺少 DOI' };
    const url =
      `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(`DOI:"${doi}"`)}` +
      '&format=json&resultType=core&pageSize=5';
    const { data } = await requestJson(http, url, { provider: ID }, ctx, retry);
    if (!asRecord(data)) throw new ProviderRequestError(invalidResponseError(ID, 'Europe PMC 响应不是对象'));
    const record = selectEuropePmcRecord(data, doi);
    if (!record) return { status: 'not_found', notes: ['Europe PMC 未收录该 DOI'] };
    const text = cleanMarkup(asString(record.abstractText));
    if (!text) return { status: 'not_found', notes: ['Europe PMC 记录无摘要'] };
    if (text.length < MIN_ABSTRACT_CHARACTERS) {
      return { status: 'not_found', notes: [`Europe PMC 摘要过短（${text.length} 字符）`] };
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
