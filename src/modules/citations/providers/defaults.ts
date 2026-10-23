import type { HttpClient } from '../../../contracts/http.js';
import type { CitationProvider } from '../types.js';
import { createCrossrefProvider } from './crossref.js';
import { createOpenAlexProvider } from './openalex.js';
import { createSemanticScholarProvider } from './semantic-scholar.js';

export interface DefaultProviderOptions {
  http: HttpClient;
  timeoutMs?: number;
}

/** 默认三来源。顺序由设置决定，这里只给出实例。 */
export function createDefaultCitationProviders(options: DefaultProviderOptions): CitationProvider[] {
  return [
    createOpenAlexProvider(options),
    createSemanticScholarProvider(options),
    createCrossrefProvider(options),
  ];
}
