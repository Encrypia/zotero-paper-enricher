import type { AiController } from '../ai-controller.js';
import type { TermLibrary } from '../terms.js';
import { groupSimilarTerms, similarTerms, termKey } from '../terms.js';
import { createNullLogger } from '../../contracts/logging.js';
import { currentDocument, requireElement, type DomDocument } from './dom-types.js';
import { createElement } from './shared.js';

export function mountTermsWindow(options: { controller: AiController; termLibrary: TermLibrary; doc?: DomDocument | null }): () => void {
  const candidate = options.doc ?? currentDocument(); if (!candidate) return () => undefined;
  const doc: DomDocument = candidate;
  const controller = options.controller, library = options.termLibrary;
  const list = requireElement(doc, 'terms'), status = requireElement(doc, 'status'), view = requireElement(doc, 'view');
  const capacity = requireElement(doc, 'capacity'), mergeBox = requireElement(doc, 'merge-box'), mergeTarget = requireElement(doc, 'merge-target');
  const similarBox = doc.getElementById('similar-box'), similarGroups = doc.getElementById('similar-groups'), similarHint = doc.getElementById('similar-hint');
  const findSimilar = doc.getElementById('btn-find-similar');
  /** 相似词分组面板是否展开（合并后按最新词表重算）。 */
  let similarOpen = false;
  let disposed = false, mergeFrom: string | null = null, saved: string[] = [], revision = 0;
  /** 处理中的词条（按 termKey）：同一词条不重复提交，其它词条与搜索照常可用。 */
  const inFlight = new Set<string>();
  const context = () => ({ jobId: 'pe-terms-user-edit', signal: new AbortController().signal, logger: createNullLogger(), now: () => new Date().toISOString(), reportProgress() {} });
  /**
   * 执行一次词表操作。
   *
   * 不设全局 busy 锁：词表改写很慢（每次都要重写整份词表 + 别名表），锁住整个窗口会让
   * 「删一个词之后什么都点不动」。现在只有被点的那一行禁用，其它操作可以继续排队；
   * 词表本身的写入是串行的（term-library 内部队列），并发点也不会写坏。
   */
  const run = async (key: string, operation: () => Promise<void> | void, button?: { disabled: boolean }) => {
    const termKeyValue = termKey(key);
    if (inFlight.has(termKeyValue)) return;
    if (controller.state.phase === 'running' || controller.state.phase === 'previewing') return;
    inFlight.add(termKeyValue);
    if (button) button.disabled = true;
    status.textContent = `正在处理「${key}」…`;
    try { await operation(); status.textContent = '已保存。'; }
    catch (error) { status.textContent = `未完成：${error instanceof Error ? error.message : String(error)}`; }
    finally {
      inFlight.delete(termKeyValue);
      await render();
    }
  };
  const removePending = (term: string) => controller.replaceNewTerms(controller.state.newTerms.terms.filter(value => termKey(value) !== termKey(term)));
  const button = (label: string, operation: () => Promise<void> | void, key?: string) => {
    const element = createElement(doc, 'button', { text: label }); element.setAttribute('type', 'button');
    element.addEventListener('click', () => { void run(key ?? label, operation, element); }); return element;
  };
  async function render() {
    const current = ++revision;
    try {
      const entries = await library.list(context()); if (disposed || current !== revision) return;
      saved = entries.map(entry => entry.term); list.replaceChildren(); capacity.value = String(controller.state.newTerms.capacity);
      const accepted = view.value === 'saved'; const terms = accepted ? saved : controller.state.newTerms.terms;
      const locked = controller.state.phase === 'running' || controller.state.phase === 'previewing';
      capacity.disabled = locked;
      for (const term of terms) {
        const rowBusy = inFlight.has(termKey(term));
        const row = createElement(doc, 'tr'), cell = createElement(doc, 'td'), actions = createElement(doc, 'td', { className: 'actions' });
        if (rowBusy) row.setAttribute('aria-busy', 'true');
        const edit = createElement(doc, 'input'); edit.value = term; edit.disabled = locked || rowBusy; edit.setAttribute('aria-label', `编辑 ${term}`);
        const saveEdit = async () => {
          if (!termKey(edit.value)) throw new Error('词条不能为空');
          if (accepted) { await library.merge(term, edit.value, context()); await controller.applyKeywordAliases(); }
          else controller.replaceNewTerms(controller.state.newTerms.terms.map(value => value === term ? edit.value : value));
        };
        edit.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void run(term, saveEdit, save); } });
        const save = button('保存编辑', saveEdit, term); save.disabled = locked || rowBusy;
        cell.append(edit, save); row.append(cell);
        row.append(createElement(doc, 'td', { text: entries.find(entry => termKey(entry.term) === termKey(term))?.aliases.join('、') ?? '', className: 'aliases' }));
        const remove = button('删除', async () => { if (accepted) await library.remove(term, context()); else removePending(term); }, term);
        const add = button(accepted ? '已加入' : '加入词表', async () => { await library.add(edit.value, context()); removePending(term); }, term);
        const merge = button('合并…', () => {
          mergeFrom = term; const others = [...new Map([...controller.state.newTerms.terms, ...saved].filter(value => termKey(value) !== termKey(term)).map(value => [termKey(value), value])).values()];
          const similar = similarTerms(term, others); const ordered = [...similar, ...others.filter(value => !similar.includes(value))];
          mergeTarget.replaceChildren();
          for (const value of ordered) { const option = createElement(doc, 'option', { text: `${similar.includes(value) ? '相似：' : ''}${value}` }); option.setAttribute('value', value); mergeTarget.append(option); }
          mergeTarget.value = ordered[0] ?? ''; mergeBox.hidden = false;
          requireElement(doc, 'merge-label').textContent = `将“${term}”合并到所选标准词；仅建议字面相似词，确认后才建立别名。`;
        }, term);
        remove.disabled = locked || rowBusy; add.disabled = locked || rowBusy || accepted; merge.disabled = locked || rowBusy;
        actions.append(remove, add, merge); row.append(actions); list.append(row);
      }
      if (!terms.length) { const row = createElement(doc, 'tr'), cell = createElement(doc, 'td', { text: accepted ? '词表为空。' : '没有待处理新词。' }); cell.setAttribute('colspan', '3'); row.append(cell); list.append(row); }
      requireElement(doc, 'count').textContent = `待处理 ${controller.state.newTerms.terms.length} · 词表 ${saved.length}（大小写统一识别）`;
      renderSimilar();
    } catch (error) { status.textContent = `无法读取词表：${String(error)}`; }
  }
  view.addEventListener('change', () => { void render(); });
  capacity.addEventListener('change', () => controller.setContainerCapacity(Number.parseInt(capacity.value, 10)));
  requireElement(doc, 'btn-add').addEventListener('click', () => { void run('新增词条', () => {
    const input = requireElement(doc, 'new-term'); if (!termKey(input.value)) throw new Error('请输入词条');
    controller.replaceNewTerms([...controller.state.newTerms.terms, input.value]); input.value = '';
  }); });
  requireElement(doc, 'btn-merge').addEventListener('click', () => { void run(mergeFrom ?? '合并', async () => {
    if (!mergeFrom || !mergeTarget.value) throw new Error('请选择合并目标');
    const from = mergeFrom;
    await library.merge(from, mergeTarget.value, context());
    removePending(from); removePending(mergeTarget.value); await controller.applyKeywordAliases(); mergeBox.hidden = true;
  }); });
  requireElement(doc, 'btn-merge-cancel').addEventListener('click', () => { mergeBox.hidden = true; });

  /**
   * 相似词分组：只给候选，是否合并与谁是主词条由用户决定。
   * 合并走 `library.merge(副词条, 主词条)`——它会改写条目关键词并自动把副词条记为主词条的别名，
   * 之后 AI 再生成组里的副词条时会被别名表折算成主词条。
   */
  function renderSimilar(): void {
    if (!similarBox || !similarGroups) return;
    similarBox.hidden = !similarOpen;
    if (!similarOpen) return;
    similarGroups.replaceChildren();
    const source = view.value === 'saved' ? saved : controller.state.newTerms.terms;
    const groups = groupSimilarTerms(source);
    if (similarHint) {
      similarHint.textContent = groups.length
        ? `发现 ${groups.length} 组相似词条：选好主词条后点「合并」，其余词会变成它的别名。`
        : '没有发现相似词条。';
    }
    for (const group of groups) {
      const row = createElement(doc, 'div', { className: 'similar-group' });
      row.append(createElement(doc, 'span', { text: group.join('、'), className: 'members' }));
      const select = createElement(doc, 'select');
      select.setAttribute('aria-label', `选择主词条：${group[0]}`);
      for (const term of group) {
        const option = createElement(doc, 'option', { text: term });
        option.setAttribute('value', term);
        select.append(option);
      }
      select.value = group[0]!;
      const merge = createElement(doc, 'button', { text: '合并' });
      merge.setAttribute('type', 'button');
      merge.addEventListener('click', () => {
        const main = select.value.trim() || group[0]!;
        const others = group.filter(term => termKey(term) !== termKey(main));
        if (!others.length) return;
        void run(main, async () => {
          for (const term of others) {
            await library.add(main, context());
            await library.merge(term, main, context());
          }
          await controller.applyKeywordAliases();
          status.textContent = `已把 ${others.length} 个词条合并到「${main}」。`;
        });
      });
      row.append(select, merge);
      similarGroups.append(row);
    }
  }

  findSimilar?.addEventListener('click', () => {
    similarOpen = !similarOpen;
    renderSimilar();
  });

  const unsubscribe = controller.subscribe(() => { void render(); }); void render();
  return () => { disposed = true; unsubscribe(); };
}
