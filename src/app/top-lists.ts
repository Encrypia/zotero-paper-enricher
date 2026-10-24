import { BUILTIN_TOP_LISTS } from './top-lists-data.js';

/**
 * 内置 Top 期刊名单。
 *
 * 数据由 `scripts/gen-top-lists.mjs` 从 `src/ui/top-lists/*.json` 生成为 TS 常量，
 * 构建期直接内联进 bundle。不运行时读 JSON：那要用同步 XHR + `text/plain`，
 * 中文标签会被按系统字符集解码，列表里会显示乱码。
 */
export interface BuiltinTopList {
  scheme: string;
  label: string;
  edition: string | null;
  editionYear: number | null;
  journals: string[];
}

/** 全部内置名单；每次返回副本，避免调用方改到常量。 */
export function builtinTopLists(): BuiltinTopList[] {
  return BUILTIN_TOP_LISTS.map((list) => ({
    scheme: list.scheme,
    label: list.label,
    edition: list.edition,
    editionYear: list.editionYear,
    journals: [...list.journals],
  }));
}

/** 把内置名单并入现有名单：按大小写去重，保留原有顺序，新条目追加在后。 */
export function mergeTopJournals(current: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set(current.map((title) => title.trim().toLowerCase()).filter(Boolean));
  const merged = current.filter((title) => title.trim().length > 0);
  for (const raw of incoming) {
    const title = raw.trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(title);
  }
  return merged;
}
