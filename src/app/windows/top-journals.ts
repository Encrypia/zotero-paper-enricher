import type { ServiceMap } from '../../contracts/services.js';
import { createSettingsController } from '../../ui/settings-state.js';
import type { UiPreferences, UiPreferenceStore } from '../../ui/settings-state.js';
import { createMemoryPreferenceStore } from '../../ui/settings-state.js';
import { mountTopJournalsWindow } from '../../ui/dom/top-journals-window.js';
import { currentWindow } from '../../ui/dom/dom-types.js';

interface TopJournalsArgs {
  services: ServiceMap;
  preferences?: UiPreferences;
  preferenceStore?: UiPreferenceStore;
  /** 随插件打包的内置 Top 名单。 */
  topLists?: readonly { scheme: string; label: string; edition: string | null; journals: readonly string[] }[];
}

const args = (currentWindow()?.arguments?.[0] as TopJournalsArgs | undefined) ?? null;
const doc = currentWindow()?.document ?? null;
const status = doc?.getElementById('config-status') ?? null;

if (!args?.services || !doc) {
  if (status) status.textContent = '缺少服务参数，请从「设置 → 论文补全 → Top 期刊名单」打开。';
} else {
  const controller = createSettingsController({
    settings: args.services.settings,
    preferences: args.preferenceStore ?? createMemoryPreferenceStore(args.preferences),
    ai: args.services.ai,
  });

  const view = mountTopJournalsWindow({
    doc,
    builtinLists: args.topLists ?? [],
    onSave: (list) => {
      void (async () => {
        await controller.updatePreferences({ topJournalList: list });
        // 结果写在状态行，不再追加日志行。
        view.setStatus(`已保存名单：共 ${list.length} 条。`);
      })();
    },
    onReload: () => {
      void load();
    },
  });

  async function load(): Promise<void> {
    const model = await controller.load();
    view.setList(model.preferences.topJournalList);
    view.setStatus(`已保存 ${model.preferences.topJournalList.length} 条 Top 期刊。`);
  }

  void load();
}
