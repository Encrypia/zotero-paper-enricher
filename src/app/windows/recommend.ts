import type { ServiceMap } from '../../contracts/services.js';
import { createRecommendController } from '../../ui/recommend-controller.js';
import { mountRecommendWindow } from '../../ui/dom/recommend-window.js';
import { currentWindow } from '../../ui/dom/dom-types.js';
import type { UiPreferences, UiPreferenceStore } from '../../ui/settings-state.js';
import { createMemoryPreferenceStore } from '../../ui/settings-state.js';

interface RecommendArgs {
  createRecommendationPager?: () => NonNullable<import('../../ui/recommend-controller.js').RecommendControllerOptions['pageSource']>;
  services: ServiceMap;
  preferences?: UiPreferences;
  preferenceStore?: UiPreferenceStore;
  titles?: Record<string, string>;
}

const args = (currentWindow()?.arguments?.[0] as RecommendArgs | undefined) ?? null;

if (!args?.services) {
  const doc = currentWindow()?.document;
  const status = doc?.getElementById('config-status');
  if (status) status.textContent = '缺少服务参数，请从 Zotero 的文献或收藏夹右键菜单打开。';
} else {
  const store = args.preferenceStore ?? createMemoryPreferenceStore(args.preferences);
  const controller = createRecommendController({
    pageSource: args.createRecommendationPager?.(),
    services: args.services,
    preferences: store,
  });
  const titles = args.titles ?? {};
  // 种子/收藏夹/批次都由窗口参数提供（mountRecommendWindow 自己读 arguments）。
  mountRecommendWindow({
    controller,
    resolveTitle: (item) => titles[`${item.libraryId}/${item.itemKey}`] ?? null,
  });
}
