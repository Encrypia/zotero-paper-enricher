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

export interface TopJournalsWindowOptions {
  doc: DomDocument;
  onSave: (list: string[]) => void;
  onReload: () => void;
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

  const updateCount = (): void => {
    count.textContent = `${parseTopJournalList(list.value).length} 条`;
  };
  list.addEventListener('input', updateCount);

  save.addEventListener('click', () => options.onSave(parseTopJournalList(list.value)));
  reload.addEventListener('click', () => options.onReload());
  // Ctrl/Cmd + S 也保存，符合文本编辑器习惯。
  list.addEventListener('keydown', (event) => {
    if (!(event.key === 's' || event.key === 'S')) return;
    event.preventDefault();
    options.onSave(parseTopJournalList(list.value));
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
