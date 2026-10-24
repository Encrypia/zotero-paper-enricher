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
  push(tone: 'info' | 'success' | 'warning' | 'error', text: string): void;
}

export function mountTopJournalsWindow(options: TopJournalsWindowOptions): TopJournalsWindowHandle {
  const doc = options.doc;
  const status = requireElement(doc, 'config-status');
  const list = requireElement(doc, 'list');
  const count = requireElement(doc, 'count');
  const save = requireElement(doc, 'btn-save');
  const reload = requireElement(doc, 'btn-reload');
  const messages = requireElement(doc, 'messages');
  const builtin = requireElement(doc, 'builtin');
  const addBuiltin = requireElement(doc, 'btn-add-builtin');
  const builtinHint = requireElement(doc, 'builtin-hint');

  const lists = options.builtinLists ?? [];

  const updateCount = (): void => {
    count.textContent = `${parseTopJournalList(list.value).length} 条`;
  };
  list.addEventListener('input', updateCount);

  const syncBuiltinHint = (): void => {
    const chosen = lists.find((entry) => entry.scheme === builtin.value);
    if (!chosen) {
      builtinHint.textContent = lists.length ? '' : '没有可用的内置名单';
      return;
    }
    const edition = chosen.edition ? ` · ${chosen.edition}` : '';
    builtinHint.textContent = `共 ${chosen.journals.length} 条${edition}`;
  };

  // 填充内置名单下拉；没有内置名单时禁用按钮，避免点了没反应。
  for (const entry of lists) {
    const option = createElement(doc, 'option', { text: `${entry.label}（${entry.journals.length}）` });
    option.setAttribute('value', entry.scheme);
    builtin.append(option);
  }
  if (lists.length) {
    builtin.value = lists[0]?.scheme ?? '';
    builtin.addEventListener('change', syncBuiltinHint);
    syncBuiltinHint();
  } else {
    builtin.disabled = true;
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
    const chosen = lists.find((entry) => entry.scheme === builtin.value);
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
      messages.append(
        createElement(doc, 'p', { text: `${chosen.label} 里的期刊都已在名单中。`, className: 'message message-info' }),
      );
      return;
    }
    list.value = current.join('\n');
    updateCount();
    messages.append(
      createElement(doc, 'p', {
        text: `已从 ${chosen.label} 加入 ${added} 条，正在保存…`,
        className: 'message message-info',
      }),
    );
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
    push(tone, text) {
      messages.append(createElement(doc, 'p', { text, className: `message message-${tone}` }));
    },
  };
}
