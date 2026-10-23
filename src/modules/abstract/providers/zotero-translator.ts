import { MIN_ABSTRACT_CHARACTERS } from '../../../contracts/abstract.js';
import { fieldLocator } from '../../../contracts/evidence.js';
import { TaskCancelledError } from '../../../core/cancellation.js';
import { cleanMarkup, doisMatch, normalizeDoi } from '../text.js';
import type { AbstractProvider } from './types.js';

const ID = 'zotero_translator';

export const zoteroTranslatorProvider: AbstractProvider = {
  id: ID,
  label: 'Zotero DOI 元数据',
  runnableWithoutDoi: false,
  async find({ identity, ctx, doiTranslator }) {
    const doi = normalizeDoi(identity.doi);
    if (!doi) return { status: 'skipped', reason: '缺少 DOI' };
    if (!doiTranslator) return { status: 'skipped', reason: '未接入 Zotero DOI 翻译器' };

    const candidates = await doiTranslator.lookupDoi(doi, ctx);
    if (ctx.signal.aborted) throw new TaskCancelledError();
    const matched = candidates.find((candidate) => doisMatch(candidate.doi, doi));
    if (!matched) return { status: 'not_found', notes: ['Zotero 翻译器未返回该 DOI 的记录'] };
    const text = cleanMarkup(matched.abstractNote);
    if (!text) return { status: 'not_found', notes: ['Zotero 翻译器返回的记录无摘要'] };
    if (text.length < MIN_ABSTRACT_CHARACTERS) {
      return { status: 'not_found', notes: [`Zotero 翻译器摘要过短（${text.length} 字符）`] };
    }
    return {
      status: 'found',
      text,
      sourceUrl: matched.sourceUrl ?? `https://doi.org/${doi}`,
      method: 'translator',
      locator: fieldLocator('abstract'),
      matchedByTitleOnly: false,
      notes: [],
    };
  },
};
