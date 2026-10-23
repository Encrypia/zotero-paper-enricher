import type { ServiceMap } from '../../contracts/services.js';
import { createSettingsController } from '../../ui/settings-state.js';
import { mountSettingsWindow } from '../../ui/dom/settings-window.js';
import { currentWindow } from '../../ui/dom/dom-types.js';
import type { UiPreferences, UiPreferenceStore } from '../../ui/settings-state.js';
import { createMemoryPreferenceStore } from '../../ui/settings-state.js';

interface SettingsArgs {
  services: ServiceMap;
  preferences?: UiPreferences;
  preferenceStore?: UiPreferenceStore;
}

const args = (currentWindow()?.arguments?.[0] as SettingsArgs | undefined) ?? null;

if (!args?.services) {
  const doc = currentWindow()?.document;
  const status = doc?.getElementById('config-status');
  if (status) status.textContent = '缺少服务参数，请从“工具 → 论文补全设置…”打开。';
} else {
  const controller = createSettingsController({
    settings: args.services.settings,
    preferences: args.preferenceStore ?? createMemoryPreferenceStore(args.preferences),
    ai: args.services.ai,
  });
  mountSettingsWindow({ controller });
  void controller.load();
}
