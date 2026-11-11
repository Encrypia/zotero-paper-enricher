import type { WorkIdentity } from '../../contracts/identity.js';
import type { HttpClient } from '../../contracts/http.js';
import type { JobContext } from '../../contracts/jobs.js';

/** 本模块自用的小工具：不跨模块 import（越界导入检查会失败）。 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
export function normalizeDoiLoose(value: string | null | undefined): string | null {
  const clean = (value ?? '').trim().toLowerCase()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '')
    .replace(/^doi:\s*/, '');
  return /^10\.\d{4,9}\/\S+$/.test(clean) ? clean : null;
}

/**
 * 候选文献的元数据回填（题名 / 年份 / 期刊 / 作者）。
 *
 * 引文来源返回的一跳邻居经常只有 DOI，没有题名与期刊，界面就只能显示一串 DOI。
 * 这里用 OpenAlex 一次请求补齐；拿不到再退回 Crossref。两者都失败时保留原值，
 * 不编造题名，也不阻断推荐。
 */
export interface WorkMetadata {
  title: string | null;
  year: number | null;
  journal: string | null;
  authors: string[];
}

export interface WorkMetadataFetcher {
  fetch(work: WorkIdentity, ctx: JobContext): Promise<WorkMetadata | null>;
  /** 该作品是否已经信息齐全，无需回填。 */
  isComplete(work: WorkIdentity): boolean;
}

export function workNeedsMetadata(work: WorkIdentity): boolean {
  const title = String(work.title ?? '').trim();
  // 只有 DOI 或题名等于 DOI 时都算缺题名。
  const looksLikeDoi = /^10\.\d{4,9}\//i.test(title);
  return !title || looksLikeDoi || work.year === null || !String(work.journal.title ?? '').trim();
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0) : [];
}

/** OpenAlex：`title` / `publication_year` / `primary_location.source.display_name` / `authorships`。 */
export function parseOpenAlexMetadata(record: Record<string, unknown> | null): WorkMetadata | null {
  if (!record) return null;
  const title = typeof record.title === 'string' ? record.title.trim() : '';
  const year = Number.isInteger(record.publication_year) ? Number(record.publication_year) : null;
  const source = asRecord(asRecord(record.primary_location)?.source);
  const journal = typeof source?.display_name === 'string' ? source.display_name.trim() : '';
  const authorships = Array.isArray(record.authorships) ? record.authorships : [];
  const authors = authorships
    .map(entry => String(asRecord(asRecord(entry)?.author)?.display_name ?? '').trim())
    .filter(Boolean);
  if (!title && year === null && !journal) return null;
  return { title: title || null, year, journal: journal || null, authors };
}

/** Crossref：`title[]` / `container-title[]` / `issued.date-parts` / `author[].family`。 */
export function parseCrossrefMetadata(record: Record<string, unknown> | null): WorkMetadata | null {
  if (!record) return null;
  const title = strings(record.title)[0] ?? '';
  const journal = strings(record['container-title'])[0] ?? '';
  const parts = asRecord(record.issued)?.['date-parts'];
  const first = Array.isArray(parts) ? parts[0] : null;
  const year = Array.isArray(first) && Number.isInteger(first[0]) ? Number(first[0]) : null;
  const authors = (Array.isArray(record.author) ? record.author : [])
    .map(entry => String(asRecord(entry)?.family ?? '').trim())
    .filter(Boolean);
  if (!title && year === null && !journal) return null;
  return { title: title || null, year, journal: journal || null, authors };
}

/** 把回填结果合并进原身份：只补缺失字段，不覆盖已有值。 */
export function mergeMetadata(work: WorkIdentity, metadata: WorkMetadata): WorkIdentity {
  const title = String(work.title ?? '').trim();
  const keepTitle = title && !/^10\.\d{4,9}\//i.test(title);
  return {
    ...work,
    title: keepTitle ? work.title : (metadata.title ?? work.title),
    year: work.year ?? metadata.year,
    journal: {
      ...work.journal,
      title: String(work.journal.title ?? '').trim() || metadata.journal,
    },
    authors: work.authors.length ? work.authors : metadata.authors,
  };
}

export function createWorkMetadataFetcher(options: { http: HttpClient; now?: () => string }): WorkMetadataFetcher {
  return {
    isComplete: work => !workNeedsMetadata(work),
    async fetch(work, ctx) {
      const doi = normalizeDoiLoose(work.doi);
      if (!doi || ctx.signal.aborted) return null;
      const get = async (url: string): Promise<Record<string, unknown> | null> => {
        try {
          const response = await options.http.request(url, {
            method: 'GET',
            headers: { Accept: 'application/json', 'User-Agent': 'zotero-paper-enricher (mailto:noreply@example.com)' },
            signal: ctx.signal,
          });
          if (response.status !== 200) return null;
          return asRecord(JSON.parse(response.body) as unknown);
        } catch {
          return null;
        }
      };
      const openAlex = parseOpenAlexMetadata(await get(
        `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?select=id,doi,title,publication_year,primary_location,authorships`,
      ));
      if (openAlex?.title) return openAlex;
      const crossref = parseCrossrefMetadata(await get(`https://api.crossref.org/works/${encodeURIComponent(doi)}`).then(record => asRecord(record?.message)));
      return openAlex ?? crossref;
    },
  };
}
