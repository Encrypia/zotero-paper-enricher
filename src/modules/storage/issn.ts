/**
 * ISSN 与期刊别名表。
 *
 * 期刊身份以 ISSN / ISSN-L 为优先；题名与别名只作辅助匹配，
 * 单独按题名命中时必须在调用方标注不确定。别名表只做本地维护，可导入导出。
 */

import { createJournalIdentity, type JournalIdentity } from '../../contracts/identity.js';
import { normalizeTitle } from './text.js';
import { parseExtraLines } from './doi.js';

/** 规范化 ISSN：去掉 `ISSN:` 前缀与分隔符，统一 8 位并补连字符。只校验语法。 */
export function normalizeIssn(value: string | null | undefined): string | null {
  if (!value) return null;
  const compact = String(value)
    .trim()
    .replace(/^issn(?:-l)?\s*:?\s*/i, '')
    .replace(/[^0-9Xx]/g, '')
    .toUpperCase();
  if (!/^\d{7}[\dX]$/.test(compact)) return null;
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

/** ISSN 校验位（加权 8..2，模 11，10 记为 X）。 */
export function isValidIssn(value: string | null | undefined): boolean {
  const normalized = normalizeIssn(value);
  if (!normalized) return false;
  const compact = normalized.replace('-', '');
  let sum = 0;
  for (let index = 0; index < 7; index += 1) {
    sum += Number(compact.charAt(index)) * (8 - index);
  }
  const checkValue = (11 - (sum % 11)) % 11;
  const expected = checkValue === 10 ? 'X' : String(checkValue);
  return compact.charAt(7) === expected;
}

/** 从字段值中拆出多个 ISSN（以逗号、分号、顿号或空白分隔）。 */
export function extractIssns(value: string | null | undefined): string[] {
  if (!value) return [];
  const result: string[] = [];
  for (const part of String(value).split(/[,;、\s]+/)) {
    const issn = normalizeIssn(part);
    if (issn && !result.includes(issn)) result.push(issn);
  }
  return result;
}

/** 从 Extra 读取 `ISSN` / `ISSN-L` 行。 */
export function parseJournalExtra(extra: string | null | undefined): { issns: string[]; issnLs: string[] } {
  const issns: string[] = [];
  const issnLs: string[] = [];
  for (const entry of parseExtraLines(extra)) {
    if (entry.key === 'issn') {
      for (const issn of extractIssns(entry.value)) if (!issns.includes(issn)) issns.push(issn);
    } else if (entry.key === 'issn-l' || entry.key === 'issn l') {
      for (const issn of extractIssns(entry.value)) if (!issnLs.includes(issn)) issnLs.push(issn);
    }
  }
  return { issns, issnLs };
}

export interface IssnAliasEntry {
  issn: string;
  issnL: string | null;
  title: string | null;
  aliases: string[];
}

export interface JournalAliasImportReport {
  added: number;
  skipped: number;
  issues: string[];
}

export interface JournalAliasQuery {
  issn?: string | null;
  issnL?: string | null;
  title?: string | null;
  aliases?: readonly string[];
}

export interface JournalAliasTable {
  size(): number;
  entries(): IssnAliasEntry[];
  /** 直接写入一条已规范化的条目；ISSN 冲突会抛错。 */
  add(entry: IssnAliasEntry): void;
  /** 导入 JSON 数组（未知形状逐项校验），返回导入报告。 */
  importEntries(raw: readonly unknown[]): JournalAliasImportReport;
  find(issn: string | null | undefined): IssnAliasEntry | null;
  findIssnL(issnL: string | null | undefined): IssnAliasEntry | null;
  findByTitle(title: string | null | undefined): IssnAliasEntry | null;
  /** 按 ISSN → ISSN-L → 题名/别名的顺序解析期刊身份。 */
  resolve(query: JournalAliasQuery): JournalIdentity;
  export(): IssnAliasEntry[];
}

function cloneEntry(entry: IssnAliasEntry): IssnAliasEntry {
  return { issn: entry.issn, issnL: entry.issnL, title: entry.title, aliases: [...entry.aliases] };
}

function parseEntry(raw: unknown, issues: string[]): IssnAliasEntry | null {
  if (typeof raw === 'string') {
    const issn = normalizeIssn(raw);
    if (!issn) {
      issues.push(`无法识别的 ISSN：${raw}`);
      return null;
    }
    return { issn, issnL: null, title: null, aliases: [] };
  }
  if (!raw || typeof raw !== 'object') {
    issues.push('别名表条目必须是对象或 ISSN 字符串');
    return null;
  }
  const record = raw as Record<string, unknown>;
  const issn = normalizeIssn(typeof record.issn === 'string' ? record.issn : null);
  if (!issn) {
    issues.push(`条目缺少有效 ISSN：${JSON.stringify(record.issn ?? null)}`);
    return null;
  }
  if (!isValidIssn(issn)) issues.push(`ISSN ${issn} 校验位不正确，仍按原值导入`);
  const issnL = normalizeIssn(typeof record.issnL === 'string' ? record.issnL : null);
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim() : null;
  const aliases = Array.isArray(record.aliases)
    ? record.aliases.filter((alias): alias is string => typeof alias === 'string' && alias.trim().length > 0).map((alias) => alias.trim())
    : [];
  return { issn, issnL, title, aliases };
}

export function createJournalAliasTable(initial: readonly unknown[] = []): JournalAliasTable {
  const byIssn = new Map<string, IssnAliasEntry>();
  const ordered: IssnAliasEntry[] = [];
  const titleIndex = new Map<string, IssnAliasEntry[]>();

  const indexTitle = (entry: IssnAliasEntry): void => {
    const keys = new Set<string>();
    if (entry.title) keys.add(normalizeTitle(entry.title));
    for (const alias of entry.aliases) keys.add(normalizeTitle(alias));
    for (const key of keys) {
      if (!key) continue;
      const list = titleIndex.get(key) ?? [];
      list.push(entry);
      titleIndex.set(key, list);
    }
  };

  const add = (entry: IssnAliasEntry): void => {
    const issn = normalizeIssn(entry.issn);
    if (!issn) throw new TypeError(`无效 ISSN: ${entry.issn}`);
    const existing = byIssn.get(issn);
    if (existing) throw new TypeError(`ISSN ${issn} 已存在，不能重复添加`);
    const normalized: IssnAliasEntry = {
      issn,
      issnL: normalizeIssn(entry.issnL),
      title: entry.title?.trim() || null,
      aliases: [...entry.aliases],
    };
    byIssn.set(issn, normalized);
    ordered.push(normalized);
    indexTitle(normalized);
  };

  const find = (issn: string | null | undefined): IssnAliasEntry | null => {
    const normalized = normalizeIssn(issn);
    if (!normalized) return null;
    const entry = byIssn.get(normalized);
    return entry ? cloneEntry(entry) : null;
  };

  const findIssnL = (issnL: string | null | undefined): IssnAliasEntry | null => {
    const normalized = normalizeIssn(issnL);
    if (!normalized) return null;
    for (const entry of ordered) {
      if (entry.issnL === normalized) return cloneEntry(entry);
    }
    return byIssn.has(normalized) ? cloneEntry(byIssn.get(normalized)!) : null;
  };

  const findByTitle = (title: string | null | undefined): IssnAliasEntry | null => {
    const key = normalizeTitle(title);
    if (!key) return null;
    const candidates = titleIndex.get(key) ?? [];
    return candidates.length === 1 ? cloneEntry(candidates[0]!) : null;
  };

  const importEntries = (raw: readonly unknown[]): JournalAliasImportReport => {
    const issues: string[] = [];
    let added = 0;
    let skipped = 0;
    for (const item of raw) {
      const entry = parseEntry(item, issues);
      if (!entry) {
        skipped += 1;
        continue;
      }
      if (byIssn.has(entry.issn)) {
        skipped += 1;
        issues.push(`ISSN ${entry.issn} 已存在，跳过`);
        continue;
      }
      add(entry);
      added += 1;
    }
    return { added, skipped, issues };
  };

  const resolve = (query: JournalAliasQuery): JournalIdentity => {
    const issn = normalizeIssn(query.issn ?? null);
    const issnL = normalizeIssn(query.issnL ?? null);
    const title = query.title?.trim() || null;
    const aliasList = [...(query.aliases ?? [])].filter((alias) => alias.trim().length > 0);

    const direct = find(issn) ?? (issnL ? find(issnL) ?? findIssnL(issnL) : null);
    const entry = direct ?? findByTitle(title) ?? aliasList.map((alias) => findByTitle(alias)).find((found) => found !== null) ?? null;
    if (!entry) {
      return createJournalIdentity({ issn, issnL, title, aliases: aliasList });
    }
    const aliases = new Set<string>(entry.aliases);
    if (entry.title && title && normalizeTitle(entry.title) !== normalizeTitle(title)) aliases.add(title);
    for (const alias of aliasList) aliases.add(alias);
    return createJournalIdentity({
      issn: entry.issn ?? issn,
      issnL: entry.issnL ?? issnL,
      title: entry.title ?? title,
      aliases: [...aliases],
    });
  };

  const table: JournalAliasTable = {
    size: () => ordered.length,
    entries: () => ordered.map(cloneEntry),
    add,
    importEntries,
    find,
    findIssnL,
    findByTitle,
    resolve,
    export: () => ordered.map(cloneEntry),
  };

  if (initial.length) table.importEntries(initial);
  return table;
}
