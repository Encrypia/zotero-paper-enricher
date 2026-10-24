import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import type { MaterialCoverage } from '../../contracts/material.js';
import { renderCoverage, truncate } from '../display.js';
import type { RecommendController } from '../recommend-controller.js';
import type { DomDocument, DomWindow } from './dom-types.js';
import { currentDocument, currentWindow, requireElement } from './dom-types.js';
import { createElement, setStatusLine } from './shared.js';

/**
 * 推荐窗口 DOM 绑定（人工验收）。
 * “本次依据”列出种子与覆盖情况；候选按状态着色，并在导入前显示具体预览。
 */
export interface RecommendSeedInput {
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
  const resultsBody = requireElement(doc, 'results');
  const runButton = requireElement(doc, 'btn-run');
  const nextButton = requireElement(doc, 'btn-next');
  const importPreview = requireElement(doc, 'import-preview');

  const render = (): void => {
    const state = controller.state;
    const seedText = `种子 ${state.seeds.length} 篇`;
    const collectionText = state.collection
      ? `目标收藏夹 ${state.collection.collectionKey}${state.includeSubcollections ? '（含子收藏夹）' : ''}`
      : '未确定目标收藏夹';
    // 窗口不再显示消息列表：失败原因直接接在状态行末尾。
    const lastError = [...state.messages].reverse().find((message) => message.tone === 'error');
    const errorText = lastError ? ` · ${lastError.text}` : '';
    setStatusLine(
      status,
      `${seedText} · ${collectionText} · 每批 ${state.batchSize} 条 · 已显示 ${state.visibleCount}/${state.candidates.length}${errorText}`,
    );
    runButton.disabled = state.phase === 'running' || (!state.collection && !state.seeds.length);
    nextButton.disabled = state.visibleCount >= state.candidates.length;

    seedsBody.replaceChildren();
    for (const seed of state.seeds) {
      const tr = doc.createElement('tr');
      const titleCellElement = doc.createElement('td');
      titleCellElement.className = 'cell cell-title';
      const title = options.resolveTitle?.(seed.item) ?? seed.label;
      titleCellElement.append(createElement(doc, 'span', { text: truncate(title, 90) }));
      tr.append(titleCellElement);
      const coverageCell = doc.createElement('td');
      coverageCell.textContent = `${renderCoverage(seed.coverage)}${seed.hasKeywords ? ' · 已建索引' : ' · 无关键词索引'}`;
      tr.append(coverageCell);
      const noteCell = doc.createElement('td');
      noteCell.textContent = seed.note ?? '';
      tr.append(noteCell);
      seedsBody.append(tr);
    }

    resultsBody.replaceChildren();
    for (const candidate of state.candidates.slice(0, state.visibleCount)) {
      const tr = doc.createElement('tr');
      tr.className = `candidate candidate-${candidate.status}`;
      const titleCellElement = doc.createElement('td');
      titleCellElement.className = 'cell cell-title';
      const title = candidate.work.title ?? candidate.key;
      titleCellElement.append(createElement(doc, 'span', { text: truncate(title, 90), title }));
      const meta: string[] = [candidate.work.year === null ? '年份未知' : String(candidate.work.year)];
      if (candidate.work.journal.title) meta.push(candidate.work.journal.title);
      titleCellElement.append(createElement(doc, 'small', { text: meta.join(' · '), className: 'cell-hint' }));
      tr.append(titleCellElement);

      const statusCell = doc.createElement('td');
      statusCell.className = `status status-${candidate.tone}`;
      statusCell.textContent = candidate.statusLabel;
      tr.append(statusCell);

      const reasonCell = doc.createElement('td');
      reasonCell.textContent = candidate.reasons.join('；');
      if (candidate.missing.length) {
        reasonCell.append(createElement(doc, 'small', { text: `缺失：${candidate.missing.join('；')}`, className: 'cell-hint' }));
      }
      tr.append(reasonCell);

      const actionCell = doc.createElement('td');
      const plan = controller.planImport(candidate.key);
      const importButton = createElement(doc, 'button', { text: '导入到收藏夹' });
      importButton.setAttribute('type', 'button');
      importButton.disabled = candidate.status === 'in_current_collection';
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
