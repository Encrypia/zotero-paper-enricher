import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import type { MaterialCoverage } from '../../contracts/material.js';
import { truncate } from '../display.js';
import type { RecommendController, SeedMetrics } from '../recommend-controller.js';
import type { DomDocument, DomWindow } from './dom-types.js';
import { currentDocument, currentWindow, requireElement } from './dom-types.js';
import { createElement, fitHeaderColumns, setStatusLine } from './shared.js';
import { createNetworkView } from './recommend-network.js';

/**
 * 推荐窗口 DOM 绑定（人工验收）。
 * “本次依据”列出种子与覆盖情况；候选按状态着色，并在导入前显示具体预览。
 */
export interface RecommendSeedInput extends SeedMetrics {
  item: ItemRef;
  label?: string;
  coverage?: MaterialCoverage;
  hasKeywords?: boolean;
  note?: string | null;
}

export interface RecommendWindowArguments {
  collection?: CollectionRef | null;
  seeds?: RecommendSeedInput[];
  includeSubcollections?: boolean;
  batchSize?: number;
}

export interface RecommendWindowOptions {
  controller: RecommendController;
  doc?: DomDocument | null;
  win?: DomWindow | null;
  resolveTitle?: (item: ItemRef) => string | null;
}

function readArguments(win: DomWindow | null): RecommendWindowArguments {
  return (win?.arguments?.[0] as RecommendWindowArguments | undefined) ?? {};
}

export function mountRecommendWindow(options: RecommendWindowOptions): () => void {
  const doc = options.doc ?? currentDocument();
  if (!doc) return () => undefined;
  const win = options.win ?? currentWindow();
  const controller = options.controller;
  const args = readArguments(win);
  if (args.seeds || args.collection !== undefined) {
    controller.setContext({
      collection: args.collection ?? null,
      seeds: args.seeds ?? [],
      includeSubcollections: args.includeSubcollections ?? false,
      batchSize: args.batchSize,
    });
  }

  const status = requireElement(doc, 'config-status');
  const seedsBody = requireElement(doc, 'seeds');
  const expandedSeeds = new Set<string>();
  const fitHeaders = () => fitHeaderColumns(doc, 'seeds');
  fitHeaders();
  win?.addEventListener('load', fitHeaders);
  win?.addEventListener('resize', fitHeaders);
  const resultsBody = requireElement(doc, 'results');
  const runButton = requireElement(doc, 'btn-run');
  const nextButton = requireElement(doc, 'btn-next');
  const importPreview = requireElement(doc, 'import-preview');
  const network = createNetworkView(doc, controller);
  win?.addEventListener('resize', () => network.render());
  const cancelButton = doc.getElementById('btn-cancel');
  cancelButton?.addEventListener('click', () => controller.cancel());

  const render = (): void => {
    const state = controller.state;
    const seedText = `种子 ${state.seeds.length} 篇`;
    const collectionText = state.collection
      ? `目标收藏夹 ${state.collection.collectionKey}${state.includeSubcollections ? '（含子收藏夹）' : ''}`
      : '未确定目标收藏夹';
    // 窗口不再显示消息列表：失败原因直接接在状态行末尾。
    const lastMessage = state.messages.at(-1);
    const errorText = lastMessage ? ` · ${lastMessage.text}` : '';
    setStatusLine(
      status,
      `${seedText} · ${collectionText} · 每批 ${state.batchSize} 条 · 已显示 ${state.visibleCount}/${state.candidates.length}${errorText}`,
    );
    runButton.disabled = state.phase === 'running' || (!state.collection && !state.seeds.length);
    nextButton.disabled = state.phase === 'running' || (!state.hasMore && state.visibleCount >= state.candidates.length);
    if(cancelButton)cancelButton.disabled=state.phase!=='running';
    network.render();

    seedsBody.replaceChildren();
    for (const [index, seed] of state.seeds.entries()) {
      const key = `${seed.item.libraryId}/${seed.item.itemKey}`;
      const tr = doc.createElement('tr');
      tr.setAttribute('data-key', key);
      tr.setAttribute('data-row-parity', index % 2 ? 'odd' : 'even');
      const title = options.resolveTitle?.(seed.item) ?? seed.label;
      const titleCell = createElement(doc, 'td', { text: truncate(title, 90) }); titleCell.title = title;
      tr.append(titleCell);
      const count = (value: number | null | undefined, unit = '') => value === null || value === undefined ? '—' : `${value}${unit}`;
      for (const value of [count(seed.abstractCharacters), count(seed.referencesCount), count(seed.citationsCount), count(seed.keywordCount)]) tr.append(createElement(doc, 'td', { text: value }));
      const detail = createElement(doc, 'tr', { className: 'detail-row' });
      detail.setAttribute('data-row-parity', index % 2 ? 'odd' : 'even');
      const cell = createElement(doc, 'td', { text: title }); cell.setAttribute('colspan', '5'); detail.append(cell);
      detail.hidden = !expandedSeeds.has(key); tr.setAttribute('data-expanded', detail.hidden ? 'false' : 'true');
      tr.addEventListener('click', () => {
        detail.hidden = !detail.hidden;
        if (detail.hidden) expandedSeeds.delete(key); else expandedSeeds.add(key);
        tr.setAttribute('data-expanded', detail.hidden ? 'false' : 'true');
      });
      seedsBody.append(tr, detail);
    }

    resultsBody.replaceChildren();
    for (const [index, candidate] of state.candidates.slice(0, state.visibleCount).entries()) {
      const tr = doc.createElement('tr');
      tr.className = `candidate candidate-${candidate.status}`;
      tr.setAttribute('data-key', candidate.key);
      tr.setAttribute('data-row-parity', index % 2 ? 'odd' : 'even');
      const titleCellElement = doc.createElement('td');
      titleCellElement.className = 'cell cell-title';
      const title = candidate.work.title ?? candidate.key;
      titleCellElement.append(createElement(doc, 'span', { text: truncate(title, 90), title }));
      const meta: string[] = [];
      if (candidate.work.journal.title) meta.push(candidate.work.journal.title);
      titleCellElement.append(createElement(doc, 'small', { text: meta.join(' · '), className: 'cell-hint' }));
      tr.append(titleCellElement);
      tr.append(createElement(doc, 'td', { text: candidate.work.year === null ? '—' : String(candidate.work.year) }));
      tr.append(createElement(doc, 'td', { text: candidate.citationCount === null ? '—' : String(candidate.citationCount) }));

      const statusCell = doc.createElement('td');
      statusCell.className = `status status-${candidate.tone}`;
      statusCell.textContent = candidate.statusLabel;
      tr.append(statusCell);

      const reasonCell = doc.createElement('td');
      const reasons = candidate.reasons.join('；') || '—';
      reasonCell.textContent = reasons;
      reasonCell.title = reasons;
      reasonCell.className = 'recommend-reasons';
      tr.append(reasonCell);

      const actionCell = doc.createElement('td');
      const plan = controller.planImport(candidate.key);
      const importButton = createElement(doc, 'button', { text: '导入到收藏夹' });
      importButton.setAttribute('type', 'button');
      importButton.disabled = candidate.status === 'in_current_collection' || state.importedKeys.includes(candidate.key) || !state.collection;
      importButton.addEventListener('click', () => {
        importPreview.textContent = plan ?? '导入前请先确认目标收藏夹。';
        void controller.importCandidate(candidate.key);
      });
      actionCell.append(importButton);
      tr.append(actionCell);
      resultsBody.append(tr);
    }
  };

  runButton.addEventListener('click', () => {
    void controller.run();
  });
  nextButton.addEventListener('click', () => controller.nextBatch());

  const unsubscribe = controller.subscribe(() => render());
  render();
  return () => {
    unsubscribe();
    controller.dispose();
  };
}
