import type { JournalIdentity } from '../../contracts/identity.js';
import type { MetricMatchEvidence } from '../../contracts/metrics.js';

/**
 * 期刊匹配。
 *
 * 规则固定如下，不做任何近似或模糊推断：
 * - ISSN 完全一致：0.95；
 * - ISSN-L 完全一致：0.90；
 * - 刊名（或别名）完全一致（规范化后）：0.70，且不确定；
 * - 查询与记录都带标识但没有任何一个相同：拒绝（同名误配）；
 * - 只做世系/标点/大小写/全半角归一化，不做编辑距离、子串或包含匹配。
 */
export const MATCH_CONFIDENCE = {
  issn: 0.95,
  issnL: 0.9,
  title: 0.7,
} as const;

export interface JournalMatchRecord {
  issn: string | null;
  issnL: string | null;
  title: string | null;
  aliases: readonly string[];
}

export interface JournalMatch {
  evidence: MetricMatchEvidence;
  uncertain: boolean;
}

export type MatchOutcome =
  | { kind: 'matched'; match: JournalMatch }
  | { kind: 'conflict'; reason: string }
  | { kind: 'none' };

/** 查询侧 ISSN 只做格式归一化，不校验校验位（Zotero 条目里的历史数据可能不规范）。 */
export function formatIssnLoose(value: string | null | undefined): string | null {
  if (!value) return null;
  const compact = value.replace(/[\s-]/g, '').toUpperCase();
  if (!/^\d{7}[\dX]$/.test(compact)) {
    const trimmed = value.trim();
    return trimmed ? trimmed.toUpperCase() : null;
  }
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

/**
 * 刊名规范化：全半角统一、大小写不敏感、空白折叠、去掉包裹性标点。
 * 只用于“完全一致”判断，不会把不同题名判为相同。
 */
export function normalizeJournalTitle(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, ' ')
    .replace(/[.,;:!?'"“”‘’()[\]{}]/g, '')
    .trim();
  return normalized || null;
}

function titlesOf(record: JournalMatchRecord): string[] {
  const values = [record.title, ...record.aliases]
    .map((value) => normalizeJournalTitle(value))
    .filter((value): value is string => value !== null);
  return [...new Set(values)];
}

function targetTitlesOf(journal: JournalIdentity): string[] {
  const values = [journal.title, ...journal.aliases]
    .map((value) => normalizeJournalTitle(value))
    .filter((value): value is string => value !== null);
  return [...new Set(values)];
}

export function matchJournal(journal: JournalIdentity, record: JournalMatchRecord): MatchOutcome {
  const targetIssn = formatIssnLoose(journal.issn);
  const targetIssnL = formatIssnLoose(journal.issnL);
  const recordIssn = formatIssnLoose(record.issn);
  const recordIssnL = formatIssnLoose(record.issnL);

  if (targetIssn && (recordIssn === targetIssn || recordIssnL === targetIssn)) {
    return {
      kind: 'matched',
      match: {
        evidence: { matchedBy: 'issn', confidence: MATCH_CONFIDENCE.issn, matchedValue: targetIssn },
        uncertain: false,
      },
    };
  }
  if (targetIssnL && (recordIssnL === targetIssnL || recordIssn === targetIssnL)) {
    return {
      kind: 'matched',
      match: {
        evidence: { matchedBy: 'issn_l', confidence: MATCH_CONFIDENCE.issnL, matchedValue: targetIssnL },
        uncertain: false,
      },
    };
  }
  if ((targetIssn || targetIssnL) && (recordIssn || recordIssnL)) {
    return { kind: 'conflict', reason: 'ISSN/ISSN-L 与查询期刊不一致' };
  }

  const recordTitles = titlesOf(record);
  const targetTitles = targetTitlesOf(journal);
  const shared = targetTitles.filter((title) => recordTitles.includes(title));
  if (!shared.length) return { kind: 'none' };

  const matchedValue = shared[0] ?? null;
  const titleHit = normalizeJournalTitle(record.title) === matchedValue;
  return {
    kind: 'matched',
    match: {
      evidence: {
        matchedBy: titleHit ? 'title' : 'alias',
        confidence: MATCH_CONFIDENCE.title,
        matchedValue,
      },
      uncertain: true,
    },
  };
}

/** 期刊身份键，用于检测“同名不同刊”的歧义。 */
export function journalIdentityKey(journal: JournalMatchRecord): string {
  const issn = formatIssnLoose(journal.issn);
  if (issn) return `issn:${issn}`;
  const issnL = formatIssnLoose(journal.issnL);
  if (issnL) return `issn_l:${issnL}`;
  return `title:${normalizeJournalTitle(journal.title) ?? ''}`;
}
