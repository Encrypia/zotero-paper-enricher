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

/** 推荐窗口每次追加的文献数；用户按一次「推荐文献」就多一批。 */
export const RECOMMEND_BATCH_SIZE = 10;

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
      // 推荐窗口自带批次：每点一次「推荐文献」就追加 10 篇，不沿用补全窗口的批量偏好。
      batchSize: args.batchSize ?? RECOMMEND_BATCH_SIZE,
    });
  }

  const status = requireElement(doc, 'config-status');
  const seedsBody = requireElement(doc, 'seeds');
  const expandedSeeds = new Set<string>();
  const fitHeaders = () => fitHeaderColumns(doc, 'seeds');
  fitHeaders();
  win?.addEventListener('load', fitHeaders);
  win?.addEventListener('resize', fitHeaders);
  const candidateList = requireElement(doc, 'candidate-list');
  const candidateCount = doc.getElementById('candidate-count');
  const runButton = requireElement(doc, 'btn-run');
  // 名字仍叫「推荐文献」：每点一次在右栏尾部追加一批（10 篇）。
  const moreButton = requireElement(doc, 'btn-more');
  const importPreview = requireElement(doc, 'import-preview');
  let selectedKey: string | null = null;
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
    const shown = state.candidates.slice(0, state.visibleCount);
    const remaining = state.candidates.length - shown.length;
    moreButton.disabled = state.phase === 'running' || (!state.hasMore && remaining <= 0);
    moreButton.textContent = state.hasMore || remaining > 0 ? `推荐文献（再来 ${state.batchSize} 篇）` : '暂无更多推荐';
    if (candidateCount) candidateCount.textContent = shown.length ? `已显示 ${shown.length}${state.hasMore || remaining > 0 ? '+' : ''}` : '';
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

    candidateList.replaceChildren();
    if (!shown.length) {
      candidateList.append(createElement(doc, 'p', {
        text: state.phase === 'running' ? '\u6b63\u5728\u5bfb\u627e\u5339\u914d\u6587\u732e\u2026' : '\u70b9\u4e0b\u65b9\u300c\u63a8\u8350\u6587\u732e\u300d\u5f00\u59cb\u5bfb\u627e\u3002',
        className: 'muted',
      }));
    }
    if (selectedKey && !shown.some(candidate => candidate.key === selectedKey)) selectedKey = null;
    for (const candidate of shown) {
      const card = createElement(doc, 'div', { className: `candidate candidate-${candidate.status}` });
      card.setAttribute('data-key', candidate.key);
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.setAttribute('aria-selected', candidate.key === selectedKey ? 'true' : 'false');
      const title = candidate.work.title ?? candidate.key;
      card.append(createElement(doc, 'span', { text: truncate(title, 80), title, className: 'candidate-title' }));
      const meta: string[] = [];
      if (candidate.work.year !== null) meta.push(String(candidate.work.year));
      if (candidate.work.journal.title) meta.push(candidate.work.journal.title);
      meta.push(candidate.citationCount === null ? '\u88ab\u5f15\u672a\u77e5' : `\u88ab\u5f15 ${candidate.citationCount}`);
      if (candidate.statusLabel) meta.push(candidate.statusLabel);
      card.append(createElement(doc, 'span', { text: meta.join(' \u00b7 '), className: 'candidate-meta' }));
      const reasons = candidate.reasons.join('\uff1b');
      if (reasons) card.title = reasons;
      const pick = (): void => {
        selectedKey = candidate.key;
        // 选中后先给出导入预览，再在网络与底部详情里高亮该文献。
        importPreview.textContent = controller.planImport(candidate.key) ?? '';
        network.select(candidate.key);
        render();
      };
      card.addEventListener('click', pick);
      card.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault?.();
        pick();
      });
      candidateList.append(card);
    }
  };

  runButton.addEventListener('click', () => {
    void controller.run();
  });
  moreButton.addEventListener('click', () => controller.nextBatch());

  const unsubscribe = controller.subscribe(() => render());
  render();
  return () => {
    unsubscribe();
    controller.dispose();
  };
}
