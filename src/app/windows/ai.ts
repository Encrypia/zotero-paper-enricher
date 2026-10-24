import type { JobContext } from '../../contracts/jobs.js';
import type { ServiceMap } from '../../contracts/services.js';
import { enrichAiItems } from '../material.js';
import { createAiController } from '../../ui/ai-controller.js';
import { mountAiWindow, type AiWindowItemInput } from '../../ui/dom/ai-window.js';
import { currentWindow } from '../../ui/dom/dom-types.js';
import type { UiPreferences, UiPreferenceStore } from '../../ui/settings-state.js';
import { createMemoryPreferenceStore } from '../../ui/settings-state.js';

interface AiArgs {
  services: ServiceMap;
  aiItems?: AiWindowItemInput[];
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
  const controller = createAiController({ services, preferences: store });
  const titles = args.titles ?? {};
  const inputs = args.aiItems ?? [];

  /** 读库里已有的简记与关键词，供「只补空缺」判断与列表展示。 */
  async function withStoredFacts(items: readonly AiWindowItemInput[]): Promise<AiWindowItemInput[]> {
    const ctx = args?.createContext?.('window-ai-read') ?? null;
    if (!ctx) return [...items];
    return enrichAiItems(items, services, ctx);
  }

  void withStoredFacts(inputs).then((items) => {
    mountAiWindow({
      controller,
      items,
      resolveTitle: (item) => titles[`${item.libraryId}/${item.itemKey}`] ?? null,
    });
  });
}
