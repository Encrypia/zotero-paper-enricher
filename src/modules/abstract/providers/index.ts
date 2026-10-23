import { PROVIDER_IDS } from '../settings.js';
import { crossrefProvider } from './crossref.js';
import { dataciteProvider } from './datacite.js';
import { europePmcProvider } from './europepmc.js';
import { localPdfProvider } from './local-pdf.js';
import { openAlexProvider } from './openalex.js';
import { pubmedProvider } from './pubmed.js';
import { publisherPageProvider } from './publisher.js';
import { semanticScholarProvider } from './semantic-scholar.js';
import type { AbstractProvider } from './types.js';
import { zoteroTranslatorProvider } from './zotero-translator.js';

/** 内置摘要来源；顺序由设置决定，这里只按 id 建索引。 */
const BUILTIN: readonly AbstractProvider[] = [
  crossrefProvider,
  openAlexProvider,
  europePmcProvider,
  semanticScholarProvider,
  dataciteProvider,
  pubmedProvider,
  publisherPageProvider,
  zoteroTranslatorProvider,
  localPdfProvider,
];

export function findBuiltinProvider(id: string): AbstractProvider | null {
  return BUILTIN.find((provider) => provider.id === id) ?? null;
}

export function listBuiltinProviderIds(): string[] {
  return BUILTIN.map((provider) => provider.id);
}

export { PROVIDER_IDS };
export type { AbstractProvider };
