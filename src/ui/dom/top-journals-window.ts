import type { DomDocument } from './dom-types.js';
import { requireElement } from './dom-types.js';
import { createElement } from './shared.js';
import { applySort, attachSortableHeaders, type SortState } from './table-sort.js';

/** 把「每行一条」的文本解析成名单；忽略空行与行内注释。 */
export function parseTopJournalList(text: string): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(line);
  }
  return list;
}

/** 内置名单只需要展示信息与条目。 */
export interface BuiltinTopListOption {
  scheme: string;
  label: string;
  edition: string | null;
  journals: readonly string[];
}

export interface TopJournalsWindowOptions {
  doc: DomDocument;
  onSave: (list: string[]) => void;
  onReload: () => void;
  /** 随插件打包的内置 Top 名单；为空时禁用「一键加入」。 */
  builtinLists?: readonly BuiltinTopListOption[];
  /** 按刊名取本地期刊信息（与「期刊信息」窗口同源）；取不到时该行其余列留空。 */
  journalInfo?: (title: string) => TopJournalInfo | null;
}

/** 「Top 名单」表里除刊名外的列，与「期刊信息」窗口一致（没有 Top 列）。 */
export interface TopJournalInfo {
  aliases: string[];
  issn: string | null;
  quartile: string | null;
  impactFactor: number | null;
  updatedAt: string | null;
}

export interface TopJournalsWindowHandle {
  setList(list: readonly string[]): void;
  setStatus(text: string): void;
}

/** 列与排序键一一对应，顺序与 xhtml 表头一致（最后一列是操作）。 */
const COLUMNS = [
  { key: 'title', label: '期刊' },
  { key: 'aliases', label: '简称 / 别名' },
  { key: 'issn', label: 'ISSN' },
  { key: 'quartile', label: '分区' },
  { key: 'impactFactor', label: 'IF' },
  { key: 'updatedAt', label: '更新时间' },
] as const;

export function mountTopJournalsWindow(options: TopJournalsWindowOptions): TopJournalsWindowHandle {
  const doc = options.doc;
  const status = requireElement(doc, 'config-status');
  const list = requireElement(doc, 'list');
  const count = requireElement(doc, 'count');
  const save = requireElement(doc, 'btn-save');
  const reload = requireElement(doc, 'btn-reload');
  const builtinToggle = requireElement(doc, 'builtin-toggle');
  const builtinMenu = requireElement(doc, 'builtin-menu');
  const addBuiltin = requireElement(doc, 'btn-add-builtin');
  const builtinHint = requireElement(doc, 'builtin-hint');
  const rows = doc.getElementById('rows');
  const search = doc.getElementById('search');
  const clear = doc.getElementById('btn-clear');

  const lists = options.builtinLists ?? [];
  let selected = lists[0]?.scheme ?? '';
  /** 表头排序：正序 → 倒序 → 取消（默认保持输入顺序）。 */
  let sort: SortState = { key: null, direction: 'asc' };
  const chosenList = (): BuiltinTopListOption | null =>
    lists.find((entry) => entry.scheme === selected) ?? null;

  const updateCount = (): void => {
    const entries = parseTopJournalList(list.value);
    const query = search?.value.trim().toLocaleLowerCase() ?? '';
    const info = (title: string): TopJournalInfo | null => options.journalInfo?.(title) ?? null;
    const value = (title: string, key: string): string | number | null => {
      if (key === 'title') return title;
      const row = info(title);
      if (!row) return null;
      switch (key) {
        case 'aliases': return row.aliases.length ? row.aliases.join('、') : null;
        case 'issn': return row.issn;
        case 'quartile': return row.quartile;
        case 'impactFactor': return row.impactFactor;
        case 'updatedAt': return row.updatedAt;
        default: return null;
      }
    };
    const visible = applySort(
      entries.filter(title => title.toLocaleLowerCase().includes(query)),
      sort,
      value,
    );
    count.textContent = query ? `${visible.length}/${entries.length} 条` : `${entries.length} 条`;
    if (clear) clear.disabled = entries.length === 0;
    if (!rows) return;
    rows.replaceChildren();
    for (const title of visible) {
      const row = createElement(doc, 'tr');
      row.setAttribute('data-title', title);
      const name = createElement(doc, 'td', { text: title }); name.title = title;
      const detail = info(title);
      const aliases = createElement(doc, 'td', { text: detail?.aliases.length ? detail.aliases.join('、') : '' });
      const issn = createElement(doc, 'td', { text: detail?.issn ?? '' });
      const quartile = createElement(doc, 'td', { text: detail?.quartile ?? '' });
      const impact = createElement(doc, 'td', { text: detail?.impactFactor === null || detail?.impactFactor === undefined ? '' : detail.impactFactor.toFixed(1) });
      const updated = createElement(doc, 'td', { text: detail?.updatedAt ?? '' });
      const action = createElement(doc, 'td');
      const remove = createElement(doc, 'button', { text: '删除' });
      remove.setAttribute('type', 'button');
      remove.setAttribute('aria-label', `删除 ${title}`);
      remove.addEventListener('click', () => {
        const remaining = parseTopJournalList(list.value).filter(value => value.toLocaleLowerCase() !== title.toLocaleLowerCase());
        list.value = remaining.join('\n'); updateCount(); options.onSave(remaining);
      });
      action.append(remove);
      row.append(name, aliases, issn, quartile, impact, updated, action);
      rows.append(row);
    }
    if (!visible.length) {
      const row = createElement(doc, 'tr');
      const cell = createElement(doc, 'td', { text: query ? '没有匹配的期刊' : '名单为空' });
      cell.setAttribute('colspan', '7'); row.append(cell); rows.append(row);
    }
  };
  list.addEventListener('input', updateCount);
  search?.addEventListener('input', updateCount);
  // 表头点击排序：与「期刊信息」窗口相同的列（没有 Top 列）。
  const headerRow = doc.getElementById('top-head');
  if (headerRow) {
    attachSortableHeaders({
      doc,
      headerRow,
      columns: COLUMNS,
      onChange: (state) => {
        sort = state;
        updateCount();
      },
    });
  }
  clear?.addEventListener('click', () => {
    list.value = ''; updateCount(); options.onSave([]);
  });

  const setMenuOpen = (open: boolean): void => {
    builtinMenu.hidden = !open;
    builtinToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  const syncBuiltinHint = (): void => {
    const chosen = chosenList();
    if (!chosen) {
      builtinHint.textContent = lists.length ? '' : '没有可用的内置名单';
      return;
    }
    builtinToggle.textContent = `${chosen.label} ▾`;
    builtinToggle.title = `内置名单：${chosen.label}`;
    const edition = chosen.edition ? ` · ${chosen.edition}` : '';
    builtinHint.textContent = `共 ${chosen.journals.length} 条${edition}`;
  };

  const buildMenu = (): void => {
    builtinMenu.replaceChildren();
    for (const entry of lists) {
      const item = createElement(doc, 'button', { text: entry.label, className: 'picker-item' });
      item.setAttribute('type', 'button');
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', entry.scheme === selected ? 'true' : 'false');
      const edition = entry.edition ? ` · ${entry.edition}` : '';
      item.title = `${entry.label}${edition}（${entry.journals.length} 条）`;
      item.addEventListener('click', () => {
        selected = entry.scheme;
        buildMenu();
        syncBuiltinHint();
        setMenuOpen(false);
        builtinToggle.focus();
      });
      builtinMenu.append(item);
    }
  };

  // 自绘下拉：Zotero 的 chrome 窗口里原生 <select>/<datalist> 弹层不可靠，这里用普通按钮列表。
  builtinToggle.addEventListener('click', () => {
    setMenuOpen(builtinMenu.hidden);
  });
  for (const host of [builtinToggle, builtinMenu]) {
    host.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMenuOpen(false);
    });
  }
  // 点窗口其它地方收起下拉；点开关本身由它自己的监听负责，这里不重复处理。
  doc.addEventListener?.('click', (event) => {
    if (event.target === builtinToggle) return;
    setMenuOpen(false);
  });

  if (lists.length) {
    syncBuiltinHint();
    buildMenu();
  } else {
    builtinToggle.disabled = true;
    addBuiltin.disabled = true;
    builtinHint.textContent = '没有可用的内置名单';
  }

  save.addEventListener('click', () => options.onSave(parseTopJournalList(list.value)));
  reload.addEventListener('click', () => options.onReload());
  // Ctrl/Cmd + S 也保存，符合文本编辑器习惯。
  list.addEventListener('keydown', (event) => {
    if (!(event.key === 's' || event.key === 'S')) return;
    event.preventDefault();
    options.onSave(parseTopJournalList(list.value));
  });

  /** 一键把内置名单并入当前名单（按大小写去重），并立即保存。 */
  addBuiltin.addEventListener('click', () => {
    const chosen = chosenList();
    if (!chosen) return;
    const current = parseTopJournalList(list.value);
    const seen = new Set(current.map((title) => title.toLowerCase()));
    let added = 0;
    for (const raw of chosen.journals) {
      const title = raw.trim();
      if (!title || seen.has(title.toLowerCase())) continue;
      seen.add(title.toLowerCase());
      current.push(title);
      added += 1;
    }
    if (!added) {
      // 不写日志：结果只放在状态行。
      status.textContent = `${chosen.label} 里的期刊都已在名单中（共 ${current.length} 条）。`;
      return;
    }
    list.value = current.join('\n');
    updateCount();
    status.textContent = `已从 ${chosen.label} 加入 ${added} 条，共 ${current.length} 条。`;
    options.onSave(current);
  });

  return {
    setList(entries) {
      list.value = entries.join('\n');
      updateCount();
    },
    setStatus(text) {
      status.textContent = text;
    },
  };
}
