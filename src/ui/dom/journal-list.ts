import type { JournalListEditor, JournalListOption, JournalListRow } from '../../app/adapters/manual-journal-list.js';
import type { DomDocument } from './dom-types.js';
import { requireElement } from './dom-types.js';
import { createElement } from './shared.js';

/**
 * 期刊列表窗口：期刊名称可搜索库内期刊，分区与 IF 只读、随名称自动更新。
 *
 * 与国家列表同一形态（输入即过滤、点选项才生效、回车取第一个匹配），
 * 但有两列只读值：它们来自期刊维度的指标，不能手工改。
 */
export function mountJournalList(doc: DomDocument, args: JournalListEditor): () => void {
  const node = (id: string) => requireElement(doc, id);
  const rows: JournalListRow[] = args.rows.map(row => ({ ...row }));
  let busy = false;
  let closed = false;

  (doc as DomDocument & { title: string }).title = '期刊列表 — ' + args.title;
  node('title').textContent = args.title;
  node('heading').textContent = '期刊列表';
  const head = doc.createElement('tr');
  for (const label of ['编号', '期刊名称（可搜索库内期刊）', '分区', 'IF', '操作']) {
    const th = doc.createElement('th');
    th.textContent = label;
    head.append(th);
  }
  node('head').append(head);

  /** 库内期刊的搜索：按刊名与期刊键过滤。 */
  const search = (query: string): JournalListOption[] => {
    const text = query.trim().toLowerCase();
    if (!text) return args.options.slice(0, 200);
    const scored: Array<{ score: number; option: JournalListOption }> = [];
    for (const option of args.options) {
      const title = option.title.toLowerCase();
      const key = option.journalKey.toLowerCase();
      const score = title === text ? 0 : title.startsWith(text) ? 1 : title.includes(text) ? 2 : key.includes(text) ? 3 : -1;
      if (score >= 0) scored.push({ score, option });
    }
    return scored.sort((left, right) => left.score - right.score || left.option.title.localeCompare(right.option.title)).slice(0, 200).map(entry => entry.option);
  };

  const journalCell = (row: JournalListRow, refresh: () => void) => {
    const cell = doc.createElement('td');
    cell.className = 'journal-cell';
    const box = doc.createElement('input');
    box.setAttribute('type', 'text');
    box.setAttribute('aria-label', '期刊名称（输入中文或英文搜索库内期刊）');
    box.setAttribute('placeholder', '输入期刊名搜索库内期刊；留空列出全部');
    box.setAttribute('autocomplete', 'off');
    box.setAttribute('role', 'combobox');
    box.value = row.journalTitle;
    box.disabled = busy;
    const original: JournalListRow = { ...row };

    const suggest = doc.createElement('div');
    suggest.className = 'journal-suggest';
    suggest.setAttribute('class', 'journal-suggest');
    suggest.setAttribute('role', 'listbox');
    setOpen(false);
    let matches: JournalListOption[] = [];
    let active = -1;

    function setOpen(open: boolean): void {
      if (open) suggest.removeAttribute('hidden');
      else suggest.setAttribute('hidden', '');
      suggest.hidden = !open;
      const style = suggest.style as unknown as Record<string, string>;
      style.display = open ? 'block' : 'none';
      box.setAttribute('aria-expanded', String(open));
    }

    const positionIt = (): void => {
      const rect = (box as unknown as { getBoundingClientRect?(): { left: number; bottom: number; width: number } })
        .getBoundingClientRect?.();
      if (!rect) return;
      const style = suggest.style as unknown as Record<string, string>;
      style.position = 'fixed';
      style.zIndex = '9999';
      style.left = `${Math.round(rect.left)}px`;
      style.top = `${Math.round(rect.bottom) + 2}px`;
      style.width = `${Math.max(240, Math.round(rect.width))}px`;
      style.maxHeight = '198px';
    };

    const paint = (): void => {
      suggest.replaceChildren();
      if (!matches.length) {
        const empty = doc.createElement('div');
        empty.className = 'journal-empty';
        empty.setAttribute('class', 'journal-empty');
        empty.textContent = '没有匹配的期刊';
        suggest.append(empty);
        setOpen(true);
        box.setAttribute('aria-expanded', 'false');
        positionIt();
        return;
      }
      matches.forEach((option, index) => {
        const item = doc.createElement('div');
        item.className = `journal-option${index === active ? ' active' : ''}`;
        item.setAttribute('class', item.className);
        item.setAttribute('role', 'option');
        item.setAttribute('data-journal-key', option.journalKey);
        item.append(createElement(doc, 'span', { text: option.title }));
        const meta = [option.quartile, option.impactFactor === null ? null : `IF ${option.impactFactor}`]
          .filter((value): value is string => Boolean(value)).join(' · ');
        if (meta) item.append(createElement(doc, 'span', { text: meta, className: 'journal-option-meta' }));
        item.addEventListener('mousedown', event => { event.preventDefault(); choose(option); });
        suggest.append(item);
      });
      setOpen(true);
      positionIt();
    };

    const hide = (): void => {
      matches = [];
      active = -1;
      suggest.replaceChildren();
      setOpen(false);
    };

    /** 选中期刊：名称、分区、IF 一起更新（后两者只读）。 */
    const choose = (option: JournalListOption): void => {
      row.journalKey = option.journalKey;
      row.journalTitle = option.title;
      row.quartile = option.quartile;
      row.impactFactor = option.impactFactor;
      box.value = option.title;
      hide();
      refresh();
      node('status').textContent = `已选择 ${option.title}`;
    };

    const restore = (): void => {
      row.journalKey = original.journalKey;
      row.journalTitle = original.journalTitle;
      row.quartile = original.quartile;
      row.impactFactor = original.impactFactor;
      box.value = original.journalTitle;
      hide();
      refresh();
      node('status').textContent = '未匹配到库内期刊，已恢复原值';
    };

    const open = (): void => {
      if (busy) return;
      const text = box.value.trim();
      matches = search(text);
      active = -1;
      paint();
    };

    const typed = (): void => {
      if (busy) return;
      matches = search(box.value);
      active = matches.length ? 0 : -1;
      paint();
    };

    const accept = (): void => {
      if (busy) return;
      const picked = matches[active >= 0 ? active : 0];
      if (picked) choose(picked);
      else restore();
    };

    box.addEventListener('input', typed);
    box.addEventListener('focus', open);
    box.addEventListener('click', open);
    box.addEventListener('blur', () => {
      // 名称没有改动就不必重新匹配。
      if (box.value.trim() === row.journalTitle) { hide(); return; }
      accept();
    });
    box.addEventListener('keydown', event => {
      const key = event.key;
      if (key === 'ArrowDown') { event.preventDefault(); if (matches.length) { active = (active + 1) % matches.length; paint(); } }
      else if (key === 'ArrowUp') { event.preventDefault(); if (matches.length) { active = (active - 1 + matches.length) % matches.length; paint(); } }
      else if (key === 'Enter') { event.preventDefault(); accept(); }
      else if (key === 'Escape') { hide(); box.value = row.journalTitle; }
    });
    cell.append(box, suggest);
    return cell;
  };

  const render = (): void => {
    node('rows').replaceChildren();
    rows.forEach((row, index) => {
      const tr = doc.createElement('tr');
      tr.setAttribute('data-row-parity', index % 2 ? 'odd' : 'even');
      const number = doc.createElement('td');
      number.textContent = String(index + 1);
      tr.append(number);

      let refresh = (): void => undefined;
      const journalTd = journalCell(row, () => refresh());
      const quartileTd = doc.createElement('td');
      const quartile = createElement(doc, 'span', { text: row.quartile ?? '—', className: 'readonly', title: '分区来自库内期刊，随期刊名称自动更新' });
      quartileTd.append(quartile);
      const ifTd = doc.createElement('td');
      const impact = createElement(doc, 'span', { text: row.impactFactor ?? '—', className: 'readonly', title: 'IF 来自库内期刊，随期刊名称自动更新' });
      ifTd.append(impact);
      refresh = () => {
        quartile.textContent = row.quartile ?? '—';
        impact.textContent = row.impactFactor ?? '—';
      };
      tr.append(journalTd, quartileTd, ifTd);

      const actions = doc.createElement('td');
      const clear = doc.createElement('button');
      clear.textContent = '清空';
      clear.disabled = busy;
      clear.addEventListener('click', () => {
        if (busy) return;
        row.journalKey = null;
        row.journalTitle = '';
        row.quartile = null;
        row.impactFactor = null;
        render();
        node('status').textContent = '已清空这一行的期刊';
      });
      actions.append(clear);
      tr.append(actions);
      node('rows').append(tr);
    });
    node('save').disabled = busy;
  };

  node('save').addEventListener('click', () => {
    if (busy) return;
    busy = true;
    node('status').textContent = '正在保存…';
    render();
    void args.save(rows)
      .then(result => { if (!closed && !result.ok) node('status').textContent = result.message; })
      .catch(error => { if (!closed) node('status').textContent = String(error); })
      .finally(() => { busy = false; if (!closed) render(); });
  });
  node('close').addEventListener('click', () => args.cancel());
  render();
  return () => { closed = true; args.cancel(); };
}
