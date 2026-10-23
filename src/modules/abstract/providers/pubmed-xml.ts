import { cleanMarkup } from '../text.js';

export interface PubmedAbstractPart {
  label: string;
  text: string;
}

export interface PubmedRecord {
  pmid: string | null;
  dois: string[];
  abstractParts: PubmedAbstractPart[];
  /** 作者单位原始串（AffiliationInfo/Affiliation）。 */
  affiliations: string[];
  title: string | null;
}

const ARTICLE_BLOCK = /<Pubmed(?:Book)?Article\b[\s\S]*?<\/Pubmed(?:Book)?Article>/gi;

function firstMatch(source: string, pattern: RegExp): string | null {
  const match = pattern.exec(source);
  return match?.[1] ? cleanMarkup(match[1]) : null;
}

function allMatches(source: string, pattern: RegExp): string[] {
  const values: string[] = [];
  for (const match of source.matchAll(pattern)) {
    if (match[1]) values.push(cleanMarkup(match[1]));
  }
  return values;
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag);
  return match?.[1] ?? null;
}

/**
 * 解析 PubMed efetch XML。
 *
 * 0.1.6 依赖 DOMParser；模块不能依赖 Zotero/浏览器运行时，因此这里用受限正则只取
 * 摘要、DOI、PMID 与单位这些结构固定的节点。XML 明确损坏时返回空数组，由调用方判定。
 */
export function parsePubmedXml(xml: string): PubmedRecord[] {
  if (!xml || /<parsererror/i.test(xml)) return [];
  const records: PubmedRecord[] = [];
  for (const blockMatch of xml.matchAll(ARTICLE_BLOCK)) {
    const block = blockMatch[0];
    const doiBlock = /<ArticleIdList\b[\s\S]*?<\/ArticleIdList>/i.exec(block)?.[0] ?? block;
    const dois = allMatches(doiBlock, /<ArticleId\b[^>]*IdType\s*=\s*"doi"[^>]*>([\s\S]*?)<\/ArticleId>/gi);
    const abstractParts: PubmedAbstractPart[] = [];
    for (const match of block.matchAll(/<AbstractText\b([^>]*)>([\s\S]*?)<\/AbstractText>/gi)) {
      const attributes = match[1] ?? '';
      const text = cleanMarkup(match[2]);
      if (!text) continue;
      abstractParts.push({ label: attribute(attributes, 'Label') ?? '', text });
    }
    records.push({
      pmid: firstMatch(block, /<PMID\b[^>]*>([\s\S]*?)<\/PMID>/i),
      dois,
      abstractParts,
      affiliations: allMatches(block, /<Affiliation\b[^>]*>([\s\S]*?)<\/Affiliation>/gi),
      title: firstMatch(block, /<ArticleTitle\b[^>]*>([\s\S]*?)<\/ArticleTitle>/i),
    });
  }
  return records;
}

/** PubMed 摘要分段带小标题（BACKGROUND/METHODS…），保留小标题便于阅读。 */
export function pubmedAbstractText(parts: readonly PubmedAbstractPart[]): string {
  return parts
    .map((part) => (part.label ? `${part.label}: ${part.text}` : part.text))
    .filter((value) => value.trim().length > 0)
    .join('\n');
}
