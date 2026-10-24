import { METRIC_SYSTEM_LABELS } from '../../contracts/metrics.js';
import type { JournalCatalogEntry } from '../../ui/journal-catalog.js';
import { formatFetchedAt } from '../display.js';
import type { DomDocument, DomElement } from './dom-types.js';
import { requireElement } from './dom-types.js';
import { createElement } from './shared.js';

/**
 * 「期刊信息」窗口的 DOM 绑定。
 *
 * 只负责画表格与转发按钮点击；查询与写入由 `app/windows/journals.ts` 完成，
 * 因此这里不依赖任何服务。
 */
export interface JournalsWindowOptions {
  doc: DomDocument;
  onReload: () => void;
  onUpdateAll: () => void;
  onCancel: () => void;
}

export interface JournalsViewModel {
  entries: JournalCatalogEntry[];
  statusLine: string;
  busy: boolean;
  progress: { completed: number; total: number };
  messages: Array<{ tone: 'info' | 'success' | 'warning' | 'error'; text: string }>;
}

export interface JournalsWindowHandle {
  render(model: JournalsViewModel): void;
}

export function mountJournalsWindow(options: JournalsWindowOptions): JournalsWindowHandle {
  const doc = options.doc;
  const status = requireElement(doc, 'config-status');
  const rows = requireElement(doc, 'rows');
  const messages = requireElement(doc, 'messages');
  const progress = requireElement(doc, 'progress');
  const reload = requireElement(doc, 'btn-reload');
  const updateAll = requireElement(doc, 'btn-update-all');
  const cancel = requireElement(doc, 'btn-cancel');

  reload.addEventListener('click', () => options.onReload());
  updateAll.addEventListener('click', () => options.onUpdateAll());
  cancel.addEventListener('click', () => options.onCancel());

  const cell = (text: string, tone: 'value' | 'empty' | 'partial' = 'value'): DomElement => {
    const element = createElement(doc, 'td', { text });
    element.className = `cell cell-${tone}`;
    return element;
  };

  return {
    render(model) {
      status.textContent = model.statusLine;
      reload.disabled = model.busy;
      updateAll.disabled = model.busy || model.entries.length === 0;
      cancel.disabled = !model.busy;
      progress.textContent = `${model.progress.completed}/${model.progress.total}`;

      messages.replaceChildren();
      for (const message of model.messages.slice(-6)) {
        messages.append(createElement(doc, 'p', { text: message.text, className: `message message-${message.tone}` }));
      }

      rows.replaceChildren();
      if (!model.entries.length) {
        const empty = createElement(doc, 'td', { text: '还没有收录任何期刊；先跑一次「条目信息补全」即可。' });
        empty.setAttribute('colspan', '8');
        empty.className = 'cell cell-empty';
        const tr = createElement(doc, 'tr');
        tr.append(empty);
        rows.append(tr);
        return;
      }

      for (const entry of model.entries) {
        const tr = createElement(doc, 'tr');
        tr.setAttribute('data-key', entry.journalKey);

        const title = cell(entry.title ?? entry.journalKey);
        tr.append(title);
        tr.append(cell(entry.aliases.length ? entry.aliases.join('、') : '无', entry.aliases.length ? 'value' : 'empty'));
        tr.append(cell(entry.issn ?? entry.issnL ?? '—', entry.issn ?? entry.issnL ? 'value' : 'empty'));

        const quartile = entry.quartile
          ? `${entry.quartile}${entry.quartileSystem ? `（${METRIC_SYSTEM_LABELS[entry.quartileSystem] ?? entry.quartileSystem}）` : ''}`
          : '—';
        tr.append(cell(quartile, entry.quartile ? 'value' : 'empty'));

        tr.append(
          cell(
            entry.impactFactor === null ? '—' : String(entry.impactFactor),
            entry.impactFactor === null ? 'empty' : 'value',
          ),
        );
        tr.append(
          cell(
            entry.top === null ? '未知' : entry.top ? '是' : '否',
            entry.top === null ? 'partial' : 'value',
          ),
        );
        tr.append(cell(`${entry.metricCount} 条`, 'value'));
        tr.append(cell(entry.updatedAt ? formatFetchedAt(entry.updatedAt) : '时间未知', entry.updatedAt ? 'value' : 'empty'));
        rows.append(tr);
      }
    },
  };
}
