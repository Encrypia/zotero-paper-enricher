import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import type { MaterialCoverage } from '../../contracts/material.js';
import { truncate } from '../display.js';
import type { RecommendController, SeedMetrics } from '../recommend-controller.js';
import type { DomDocument, DomWindow } from './dom-types.js';
import { currentDocument, currentWindow, requireElement } from './dom-types.js';
import { createElement } from './shared.js';
import { heatScore, relevanceScore } from '../recommend-network.js';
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
  /** 可写入的文献库列表（由接线层从 Zotero 读取）。 */
  libraries?: Array<{ libraryId: number; name: string }>;
  /** 可写入的收藏夹列表（含子收藏夹），供导入时选择。 */
  collections?: Array<{ libraryId: number; collectionKey: string; name: string; parentKey?: string | null }>;
  /** 当前文献库（下拉默认选中）。 */
  currentLibraryId?: number | null;
  /** 网络图补满一屏用的库内条目（标题/年份）。 */
  networkItems?: Array<{ libraryId: number; itemKey: string; title: string; year: number | null; citationCount?: number | null; authors?: string[]; journal?: string | null; doi?: string | null }>;
  /** 当前收藏夹（含子收藏夹）已有的条目键，用于状态判定。 */
  collectionItemKeys?: string[];
}

export interface RecommendWindowOptions {
  controller: RecommendController;
  doc?: DomDocument | null;
  win?: DomWindow | null;
  resolveTitle?: (item: ItemRef) => string | null;
}

/** 推荐窗口每次追加的文献数；用户按一次「推荐文献」就多一批。 */
export const RECOMMEND_BATCH_SIZE = 5;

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
      collectionItemKeys: args.collectionItemKeys ?? [],
      // 推荐窗口自带批次：每点一次「推荐文献」就追加 10 篇，不沿用补全窗口的批量偏好。
      batchSize: args.batchSize ?? RECOMMEND_BATCH_SIZE,
    });
  }

  const candidateList = requireElement(doc, 'candidate-list');
  // 只有一个动作按钮：第一次点开始寻找，之后每点一次在右栏尾部追加一批。
  const moreButton = requireElement(doc, 'btn-more');
  const progressWrap = doc.getElementById('recommend-progress-wrap');
  const progressBar = doc.getElementById('recommend-progress');
  const progressText = doc.getElementById('recommend-progress-text');
  let selectedKey: string | null = null;
  const network = createNetworkView(doc, controller, {
    libraries: args.libraries ?? [],
    collections: args.collections ?? [],
    currentLibraryId: args.currentLibraryId ?? args.collection?.libraryId ?? null,
    networkItems: args.networkItems,
    onSelect: (id) => { selectedKey = id?.startsWith('candidate:') ? id.slice('candidate:'.length) : null; },
  });
  win?.addEventListener('resize', () => network.render());

  const render = (): void => {
    const state = controller.state;
    // 进度条：进度条本身 + 一行说明（阶段文案 + x/总数）。
    if (progressWrap && progressText) {
      progressWrap.removeAttribute('hidden');
      const running = state.phase === 'running';
      if (running) {
        const total = Math.max(0, Math.trunc(state.progress.total ?? 0));
        const completed = Math.min(total, Math.max(0, Math.trunc(state.progress.completed ?? 0)));
        const label = state.progress.phaseLabel ?? '正在推荐';
        progressText.textContent = total > 0 ? `${label}（${completed}/${total}）` : `${label}…`;
        if (progressBar) {
          progressBar.setAttribute('max', String(Math.max(1, total)));
          progressBar.setAttribute('value', String(completed));
        }
      } else {
        // 未开始 / 已结束：显示「等待开始」，等下一次点「推荐文献」。
        progressText.textContent = state.phase === 'ready' ? '等待开始（可再点「推荐文献」取下一批）' : '等待开始';
        if (progressBar) {
          progressBar.setAttribute('max', '1');
          progressBar.setAttribute('value', '0');
        }
      }
    }
    if (state.phase === 'running') {
      moreButton.disabled = true;
      moreButton.textContent = '正在寻找匹配文献…';
    } else {
      const shown = state.candidates.slice(0, state.visibleCount);
      moreButton.disabled = !state.hasMore && shown.length > 0;
      moreButton.textContent = !shown.length ? '推荐文献' : state.hasMore ? `推荐文献（再来 ${state.batchSize} 篇）` : '暂无更多推荐';
      // 失败原因不再单独占一行：挂在按钮提示上，鼠标停一下就能看到。
      const lastMessage = state.messages.at(-1);
      moreButton.title = lastMessage?.text ?? '';
    }
    network.render();
    const shown = state.candidates.slice(0, state.visibleCount);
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
      meta.push(candidate.citationCount === null ? '被引未知' : `被引 ${candidate.citationCount}`);
      // 与网络节点同一口径：🔥 热度（被引量）、🔗 关联度（与已选文献的引用/耦合强度）。
      meta.push(`🔥 ${heatScore(candidate.citationCount) ?? '未知'}`, `🔗 ${relevanceScore(candidate.reasonFacts) ?? '未知'}`);
      if (candidate.statusLabel) meta.push(candidate.statusLabel);
      card.append(createElement(doc, 'span', { text: meta.join(' · '), className: 'candidate-meta' }));
      const reasons = candidate.reasons.join('；');
      if (reasons) card.title = reasons;
      const pick = (): void => {
        selectedKey = candidate.key;
        // 图上的节点 id 带 `candidate:` 前缀；只把这一篇画进网络。
        network.select(`candidate:${candidate.key}`);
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

  moreButton.addEventListener('click', () => {
    if (controller.state.phase === 'running') return;
    if (!controller.state.candidates.length) void controller.run();
    else controller.nextBatch();
  });

  const unsubscribe = controller.subscribe(() => render());
  render();
  // 窗口刚打开时容器还没完成布局：首帧量到的宽高是 0，画出来的图会缺失/挤在一起。
  // 这里在布局完成后补几次重绘，用户不需要先点一下节点才看到正常图形。
  const relayout = (): void => network.render();
  win?.addEventListener('load', relayout);
  win?.requestAnimationFrame?.(() => relayout());
  if (typeof setTimeout === 'function') {
    setTimeout(relayout, 60);
    setTimeout(relayout, 250);
  }
  return () => {
    unsubscribe();
    controller.dispose();
  };
}
