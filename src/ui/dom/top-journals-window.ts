import type { DomDocument } from './dom-types.js';
import { requireElement } from './dom-types.js';
import { createElement } from './shared.js';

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
}

export interface TopJournalsWindowHandle {
  setList(list: readonly string[]): void;
  setStatus(text: string): void;
}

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

  const lists = options.builtinLists ?? [];
  let selected = lists[0]?.scheme ?? '';
  const chosenList = (): BuiltinTopListOption | null =>
    lists.find((entry) => entry.scheme === selected) ?? null;

  const updateCount = (): void => {
    count.textContent = `${parseTopJournalList(list.value).length} 条`;
  };
  list.addEventListener('input', updateCount);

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
