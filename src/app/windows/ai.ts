import type { ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { ServiceMap } from '../../contracts/services.js';
import { normalizeNoteVariants } from '../../contracts/storage.js';
import { describeNoteText } from '../../ui/display.js';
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
    const enriched: AiWindowItemInput[] = [];
    for (const entry of items) {
      const result: AiWindowItemInput = { ...entry };
      try {
        const notes = await services.storage.readNotes(entry.item as ItemRef, ctx);
        if ((notes.status === 'success' || notes.status === 'partial') && notes.value) {
          const variants = normalizeNoteVariants(notes.value.variants);
          result.hasNote = variants.length > 0;
          const latest = variants[variants.length - 1];
          result.noteSnippet = latest?.note?.oneLine ?? latest?.note?.problem ?? null;
          result.noteFull = describeNoteText(latest?.note ?? null);
        }
      } catch {
        // 读不到按"没有简记"处理，交给用户手动勾选。
      }
      try {
        const keywords = await services.storage.keywords?.readItemIndex(entry.item as ItemRef, ctx);
        const index = keywords && keywords.status === 'success' ? keywords.value : null;
        if (index) result.keywords = index.topics.map((term) => term.term);
      } catch {
        // 同上
      }
      enriched.push(result);
    }
    return enriched;
  }

  void withStoredFacts(inputs).then((items) => {
    mountAiWindow({
      controller,
      items,
      resolveTitle: (item) => titles[`${item.libraryId}/${item.itemKey}`] ?? null,
    });
  });
}
