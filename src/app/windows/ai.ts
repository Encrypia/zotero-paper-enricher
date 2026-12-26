import type { HeaderSelectionStore } from '../../ui/header-selection.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { ServiceMap } from '../../contracts/services.js';
import { enrichAiItems } from '../material.js';
import { createAiController } from '../../ui/ai-controller.js';
import { mountAiWindow, type AiWindowItemInput } from '../../ui/dom/ai-window.js';
import { currentWindow } from '../../ui/dom/dom-types.js';
import type { UiPreferences, UiPreferenceStore } from '../../ui/settings-state.js';
import { createMemoryPreferenceStore } from '../../ui/settings-state.js';

interface AiLoadedItems {
  items: AiWindowItemInput[];
  titles: Record<string, string>;
}

interface AiArgs {
  readPdfVerified?:(item:import('../../contracts/identity.js').ItemRef)=>Promise<boolean>;
  headerSelections?: HeaderSelectionStore;
  onItemSaved?: (item: import('../../contracts/identity.js').ItemRef) => void;
  loadAiMaterial?: (item: import('../../contracts/identity.js').ItemRef, useFulltext: boolean, ctx: JobContext) => Promise<import('../../contracts/material.js').PaperMaterial | null>;
  services: ServiceMap;
  aiItems?: AiWindowItemInput[];
  /** 本次打开范围的条目引用（列表材料在窗口显示后异步读取）。 */
  items?: ReadonlyArray<{ libraryId: number; itemKey: string }>;
  /** 后取整个范围的本地材料与标题，避免开窗前扫描大文库。 */
  loadAiItems?: () => Promise<AiLoadedItems>;
  preferences?: UiPreferences;
  preferenceStore?: UiPreferenceStore;
  titles?: Record<string, string>;
  createContext?: (jobId: string) => JobContext;
}

const args = (currentWindow()?.arguments?.[0] as AiArgs | undefined) ?? null;

if (!args?.services) {
  const doc = currentWindow()?.document;
  const status = doc?.getElementById('config-status');
  if (status) status.textContent = '缺少服务参数，请从 Zotero 的文献或收藏夹右键菜单打开。';
} else {
  const services = args.services;
  const store = args.preferenceStore ?? createMemoryPreferenceStore(args.preferences);
  const controller = createAiController({ headerSelections: args.headerSelections, services, preferences: store, loadMaterial: args.loadAiMaterial,
    readPdfVerified:args.readPdfVerified,
    onItemSaved: args.onItemSaved,
  });
  let titles = args.titles ?? {};
  const inputs = args.aiItems ?? [];
  const win = currentWindow();
  const doc = win?.document;
  const status = doc?.getElementById('config-status');
  const runButton = doc?.getElementById('btn-run');
  let closed = false;
  win?.addEventListener('unload', () => { closed = true; });

  /** 读库里已有的简记与关键词，供「只补空缺」判断与列表展示。 */
  async function withStoredFacts(items: readonly AiWindowItemInput[]): Promise<AiWindowItemInput[]> {
    const ctx = args?.createContext?.('window-ai-read') ?? null;
    if (!ctx) return [...items];
    const enriched=await enrichAiItems(items, services, ctx);
    if(args?.readPdfVerified)for(const entry of enriched)entry.pdfVerified=await args.readPdfVerified(entry.item);
    return enriched;
  }

  const mount = (items: readonly AiWindowItemInput[], nextTitles?: Record<string, string>): void => {
    if (closed) return;
    if (nextTitles) titles = nextTitles;
    const dispose = mountAiWindow({
      controller,
      items,
      resolveTitle: (item) => titles[`${item.libraryId}/${item.itemKey}`] ?? null,
    });
    win?.addEventListener('unload', () => dispose());
  };

  if (args.loadAiItems) {
    const count = args.items?.length ?? 0;
    if (status) {
      status.textContent = count ? `正在读取 ${count} 篇文献的本地状态…` : '正在读取文献列表…';
      status.hidden = false;
    }
    if (runButton) runButton.disabled = true;
    void (async () => {
      try {
        const loaded = await args.loadAiItems!();
        if (closed) return;
        const items = await withStoredFacts(loaded.items);
        if (closed) return;
        if (status) { status.textContent = ''; status.hidden = true; }
        mount(items, loaded.titles);
      } catch (error) {
        if (closed) return;
        if (status) {
          status.textContent = `读取文献列表失败：${error instanceof Error ? error.message : String(error)}`;
          status.hidden = false;
        }
      }
    })();
  } else {
    void withStoredFacts(inputs).then((items) => mount(items));
  }
}
