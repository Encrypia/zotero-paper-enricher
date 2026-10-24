/**
 * 内置 Top 期刊名单。
 *
 * 数据随插件打包在 `content/top-lists/`（由 `src/ui/top-lists/*.json` 生成），
 * 只保留「期刊名」数组，用于一键并入用户的 Top 名单（prefs 里的 `topJournalList`）。
 * 读取用 `Zotero.File.getContentsFromURL`（同步），失败时返回空数组，不影响窗口打开。
 */
export interface BuiltinTopList {
  scheme: string;
  label: string;
  edition: string | null;
  editionYear: number | null;
  journals: string[];
}

export interface BuiltinTopListIndexEntry {
  scheme: string;
  label: string;
  edition: string | null;
  editionYear: number | null;
  journalCount: number;
  file: string;
}

export interface TopListReader {
  getContentsFromURL?(url: string): string;
}

function parseIndex(text: string): BuiltinTopListIndexEntry[] {
  const data = JSON.parse(text) as { lists?: unknown };
  if (!Array.isArray(data.lists)) return [];
  const entries: BuiltinTopListIndexEntry[] = [];
  for (const raw of data.lists) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Partial<BuiltinTopListIndexEntry>;
    if (typeof entry.scheme !== 'string' || typeof entry.file !== 'string') continue;
    entries.push({
      scheme: entry.scheme,
      label: typeof entry.label === 'string' ? entry.label : entry.scheme,
      edition: typeof entry.edition === 'string' ? entry.edition : null,
      editionYear: typeof entry.editionYear === 'number' ? entry.editionYear : null,
      journalCount: typeof entry.journalCount === 'number' ? entry.journalCount : 0,
      file: entry.file,
    });
  }
  return entries;
}

function parseList(text: string, fallback: BuiltinTopListIndexEntry): BuiltinTopList {
  const data = JSON.parse(text) as { journals?: unknown; displayLabel?: unknown; edition?: unknown };
  const journals = Array.isArray(data.journals)
    ? data.journals.filter((title): title is string => typeof title === 'string' && title.trim().length > 0)
    : [];
  return {
    scheme: fallback.scheme,
    label: typeof data.displayLabel === 'string' ? data.displayLabel : fallback.label,
    edition: typeof data.edition === 'string' ? data.edition : fallback.edition,
    editionYear: fallback.editionYear,
    journals,
  };
}

/** 读取全部内置名单；任一文件读不到就跳过，不抛错。 */
export function loadBuiltinTopLists(
  reader: TopListReader,
  baseUrl = 'chrome://paper-enricher/content/top-lists/',
): BuiltinTopList[] {
  const read = (file: string): string | null => {
    try {
      const text = reader.getContentsFromURL?.(`${baseUrl}${file}`);
      return typeof text === 'string' && text.trim() ? text : null;
    } catch {
      return null;
    }
  };

  const indexText = read('index.json');
  if (!indexText) return [];
  let entries: BuiltinTopListIndexEntry[] = [];
  try {
    entries = parseIndex(indexText);
  } catch {
    return [];
  }

  const lists: BuiltinTopList[] = [];
  for (const entry of entries) {
    const text = read(entry.file);
    if (!text) continue;
    try {
      const list = parseList(text, entry);
      if (list.journals.length) lists.push(list);
    } catch {
      // 单个名单损坏不影响其它名单
    }
  }
  return lists;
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
