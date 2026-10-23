import type { AliasEntry, AliasIssue, AliasTable, AliasTableInput, AliasTableReport } from './types.js';
import { DEFAULT_KEYWORD_SETTINGS } from './types.js';
import { normalizeTerm } from './text.js';

export interface AliasTableBuild {
  table: AliasTable;
  report: AliasTableReport;
}

function reachesTarget(chain: ReadonlyMap<string, string>, from: string, target: string): boolean {
  let current: string | undefined = from;
  const visited = new Set<string>();
  while (current) {
    if (current === target) return true;
    if (visited.has(current)) return false;
    visited.add(current);
    current = chain.get(current);
  }
  return false;
}

/**
 * 由调用方传入的 prefs 配置构造别名表。
 *
 * 只接受显式 `alias → canonical` 映射：
 * - 同一条别名只能指向一个规范词，冲突的第二条被拒绝；
 * - 映射形成环时拒绝后加入的那条；
 * - 不做任何字符串相似度合并，因此 BERT 与 RoBERTa 不会被并成一个词。
 */
export function createAliasTable(
  input: AliasTableInput = { entries: [] },
  options: { maxEntries?: number } = {},
): AliasTableBuild {
  const maxEntries = Math.max(1, Math.trunc(options.maxEntries ?? DEFAULT_KEYWORD_SETTINGS.maxAliasEntries));
  const version = input.version ?? '1';
  const chain = new Map<string, string>();
  const rejected: AliasIssue[] = [];

  for (const entry of input.entries ?? []) {
    const alias = normalizeTerm(entry.alias);
    const canonical = normalizeTerm(entry.canonical);
    if (!alias || !canonical) {
      rejected.push({ alias: entry.alias, canonical: entry.canonical, reason: '别名与规范词都不能为空' });
      continue;
    }
    if (alias === canonical) {
      rejected.push({ alias: entry.alias, canonical: entry.canonical, reason: '别名与规范词相同，无需映射' });
      continue;
    }
    const existing = chain.get(alias);
    if (existing !== undefined) {
      if (existing !== canonical) {
        rejected.push({
          alias: entry.alias,
          canonical: entry.canonical,
          reason: `同一别名已映射到「${existing}」，一条别名只能指向一个规范词`,
        });
      }
      continue;
    }
    if (reachesTarget(chain, canonical, alias)) {
      rejected.push({ alias: entry.alias, canonical: entry.canonical, reason: '映射形成环，已拒绝' });
      continue;
    }
    chain.set(alias, canonical);
  }

  const warnings: string[] = [];
  if (chain.size > maxEntries) {
    warnings.push(`别名表已有 ${chain.size} 条，超过 ${maxEntries} 条上限，建议改用文件维护`);
  }

  const table: AliasTable = {
    version,
    get size(): number {
      return chain.size;
    },
    resolve(term: string): { canonical: string; viaAlias: boolean } | null {
      const normalized = normalizeTerm(term);
      if (!normalized) return null;
      let current = normalized;
      let viaAlias = false;
      const visited = new Set<string>([current]);
      for (;;) {
        const next = chain.get(current);
        if (next === undefined || visited.has(next)) break;
        visited.add(next);
        current = next;
        viaAlias = true;
      }
      return viaAlias ? { canonical: current, viaAlias } : null;
    },
    entries(): AliasEntry[] {
      return [...chain.entries()].map(([alias, canonical]) => ({ alias, canonical }));
    },
  };

  return {
    table,
    report: {
      version,
      accepted: chain.size,
      rejected,
      warnings,
      entryCount: chain.size,
      exceedsLimit: chain.size > maxEntries,
    },
  };
}
