import type { JournalIdentity } from '../../contracts/identity.js';
import { matchJournal, type JournalMatchRecord } from './match.js';

/**
 * Top 期刊判定。
 *
 * 判定值 = (外部标记 ∪ 用户 Top 列表) − 用户移除。
 * 内置示例列表只用于展示，**不参与判定、不参与自动写入或推荐排序**。
 * 没有任何来源被加载时返回 null（未知），而不是 false。
 */
export interface TopListEntry {
  issn: string | null;
  issnL: string | null;
  title: string | null;
}

export const BUILTIN_TOP_LIST_LABEL = '示例（非官方名单）';
export const MAX_USER_TOP_ENTRIES = 500;

export interface BuiltInTopList {
  label: string;
  entries: readonly TopListEntry[];
  /** 永远为 false：内置列表仅展示。 */
  affectsRanking: false;
  /** 永远为 false：内置列表不是官方名单。 */
  officialList: false;
}

export function createTopListEntry(patch: Partial<TopListEntry> = {}): TopListEntry {
  return {
    issn: patch.issn ?? null,
    issnL: patch.issnL ?? null,
    title: patch.title ?? null,
  };
}

/** 示例数据，仅用于演示界面；不得当作官方名单。 */
export function builtInTopExample(): BuiltInTopList {
  return {
    label: BUILTIN_TOP_LIST_LABEL,
    entries: [
      createTopListEntry({ issn: '0028-0836', title: 'Nature（示例）' }),
      createTopListEntry({ issn: '0036-8075', title: 'Science（示例）' }),
      createTopListEntry({ issn: '0092-8674', title: 'Cell（示例）' }),
    ],
    affectsRanking: false,
    officialList: false,
  };
}

export interface TopResolverConfig {
  /** 用户 Top 列表（存在 prefs，由调用方传入）。 */
  userTop?: readonly TopListEntry[];
  /** 用户移除项，优先级高于所有添加来源。 */
  userRemoved?: readonly TopListEntry[];
  /** 外部来源标记（例如指标来源自带的 Top 字段）。 */
  externalTop?: readonly TopListEntry[];
  /**
   * 列表是否已加载。默认：提供了数组即视为已加载。
   * 未加载时“不在列表里”表示未知（null），不能当成否。
   */
  userListLoaded?: boolean;
  externalListLoaded?: boolean;
}

export interface TopResolution {
  /** true=是，false=否，null=未知。 */
  value: boolean | null;
  source: 'user' | 'external' | null;
  removed: boolean;
}

export interface TopResolver {
  resolve(journal: JournalIdentity): TopResolution;
  describe(): { userListLoaded: boolean; externalListLoaded: boolean; userTopCount: number; userRemovedCount: number };
}

function toRecord(entry: TopListEntry): JournalMatchRecord {
  return { issn: entry.issn, issnL: entry.issnL, title: entry.title, aliases: [] };
}

function contains(entries: readonly TopListEntry[], journal: JournalIdentity): boolean {
  return entries.some((entry) => matchJournal(journal, toRecord(entry)).kind === 'matched');
}

export function createTopResolver(config: TopResolverConfig = {}): TopResolver {
  const userTop = config.userTop ?? [];
  const userRemoved = config.userRemoved ?? [];
  const externalTop = config.externalTop ?? [];
  const userListLoaded = config.userListLoaded ?? (config.userTop !== undefined || config.userRemoved !== undefined);
  const externalListLoaded = config.externalListLoaded ?? config.externalTop !== undefined;

  return {
    resolve(journal) {
      if (userListLoaded && contains(userRemoved, journal)) {
        return { value: false, source: 'user', removed: true };
      }
      if (userListLoaded && contains(userTop, journal)) {
        return { value: true, source: 'user', removed: false };
      }
      if (externalListLoaded && contains(externalTop, journal)) {
        return { value: true, source: 'external', removed: false };
      }
      if (userListLoaded || externalListLoaded) {
        return { value: false, source: null, removed: false };
      }
      return { value: null, source: null, removed: false };
    },
    describe() {
      return {
        userListLoaded,
        externalListLoaded,
        userTopCount: userTop.length,
        userRemovedCount: userRemoved.length,
      };
    },
  };
}

/** 校验用户 Top 列表；超过 500 条建议改用文件。 */
export function validateTopListEntries(entries: readonly TopListEntry[], label = 'Top 列表'): string[] {
  const issues: string[] = [];
  if (entries.length > MAX_USER_TOP_ENTRIES) {
    issues.push(`${label}超过 ${MAX_USER_TOP_ENTRIES} 条，建议改用文件导入`);
  }
  entries.forEach((entry, index) => {
    if (!entry.issn && !entry.issnL && !entry.title) {
      issues.push(`${label}第 ${index + 1} 条缺少 ISSN / ISSN-L / 刊名`);
    }
  });
  return issues;
}
